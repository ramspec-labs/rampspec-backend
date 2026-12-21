import { describe, expect, it } from "vitest";

import { AuditService, InMemoryAuditStore } from "../audit/service.js";
import type { AuthorizationActor, Role } from "../auth/authorization.js";
import { Metrics } from "../observability/metrics.js";
import {
  auditEvidenceDownload,
  canReadEvidence,
  classifyEvidence,
  downloadEvidence,
  evidenceDownloadGrantTtl,
  issueEvidenceDownloadGrant,
  type EvidenceClassification,
  type EvidenceResource,
} from "./access.js";
import { createArtifact } from "./object-store.js";

describe("evidence access", () => {
  it("classifies credentials into quarantine and public-safe media", () => {
    expect(
      classifyEvidence({
        containsCredentials: true,
        mediaType: "application/json",
        requestedPublic: true,
      }),
    ).toBe("prohibited_quarantine");
    expect(
      classifyEvidence({
        containsCredentials: false,
        mediaType: "application/json",
        requestedPublic: true,
      }),
    ).toBe("public");
  });

  it("restricts raw, sensitive, and quarantine reads", () => {
    expect(canReadEvidence("viewer", "internal", true)).toBe(false);
    expect(canReadEvidence("maintainer", "sensitive")).toBe(true);
    expect(canReadEvidence("admin", "prohibited_quarantine")).toBe(false);
    expect(canReadEvidence("owner", "prohibited_quarantine")).toBe(true);
  });
});

describe("audit evidence downloads", () => {
  it("emits audit events containing actor, tenant, evidence ID, and outcome without sensitive fields", async () => {
    const store = new InMemoryAuditStore();
    const auditService = new AuditService(store);

    await auditEvidenceDownload({
      actorId: "user-123",
      actorType: "user",
      auditService,
      evidenceId: "artifact_00000000-0000-4000-8000-000000000001",
      organizationId: "org-stellar",
      outcome: "allowed",
      requestId: "req-1",
    });

    const events = await auditService.list("org-stellar");
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toMatchObject({
      action: "evidence.download",
      actorId: "user-123",
      actorType: "user",
      metadata: {
        evidenceId: "artifact_00000000-0000-4000-8000-000000000001",
        outcome: "allowed",
      },
      organizationId: "org-stellar",
      requestId: "req-1",
      targetId: "artifact_00000000-0000-4000-8000-000000000001",
      targetType: "evidence",
    });

    // Verify no secret, content, or signed URL fields exist in metadata
    const metadataKeys = Object.keys(event?.metadata ?? {});
    expect(metadataKeys).toEqual(["evidenceId", "outcome"]);
  });

  it("records denied and cross-tenant attempts safely without confirming existence", async () => {
    const store = new InMemoryAuditStore();
    const auditService = new AuditService(store);

    await auditEvidenceDownload({
      actorId: "user-attacker",
      auditService,
      evidenceId: "artifact_unknown_or_other_tenant",
      organizationId: "org-victim",
      outcome: "denied_cross_tenant",
      requestId: "req-2",
    });

    await auditEvidenceDownload({
      actorId: "user-restricted",
      auditService,
      evidenceId: "artifact_00000000-0000-4000-8000-000000000002",
      organizationId: "org-victim",
      outcome: "denied_permission",
      requestId: "req-3",
    });

    const events = await auditService.list("org-victim");
    expect(events).toHaveLength(2);
    expect(events[0]?.metadata.outcome).toBe("denied_cross_tenant");
    expect(events[1]?.metadata.outcome).toBe("denied_permission");
  });
});

describe("evidence download grants", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const content = new TextEncoder().encode("synthetic evidence");
  const signingSecret = new Uint8Array(32).fill(7);

  function evidence(
    overrides: {
      readonly classification?: EvidenceClassification;
      readonly id?: string;
      readonly tenantId?: string;
    } = {},
  ): EvidenceResource {
    return {
      artifact: createArtifact({
        bytes: content,
        mediaType: "text/plain",
        now,
        redactionVersion: "r1",
        retentionDays: 1,
        tenantId: overrides.tenantId ?? "org-1",
      }),
      classification: overrides.classification ?? "internal",
      id: overrides.id ?? "artifact-1",
    };
  }

  function user(userId = "user-1", role: Role = "viewer"): AuthorizationActor {
    return { amr: [], kind: "user", role, userId };
  }

  function issue(
    overrides: Partial<Parameters<typeof issueEvidenceDownloadGrant>[0]> = {},
  ) {
    return issueEvidenceDownloadGrant({
      actor: user(),
      evidence: evidence(),
      now,
      organizationId: "org-1",
      signingSecret,
      ...overrides,
    });
  }

  async function redeem(
    overrides: Partial<Parameters<typeof downloadEvidence>[0]> = {},
  ) {
    const auditStore = new InMemoryAuditStore();
    const organizationId = overrides.organizationId ?? "org-1";
    const result = await downloadEvidence({
      actor: user(),
      auditService: new AuditService(auditStore),
      evidence: evidence(),
      metrics: new Metrics(),
      now,
      organizationId,
      requestId: "req-1",
      signingSecret,
      store: { get: () => Promise.resolve(content) },
      token: issue().token,
      ...overrides,
    }).catch((error: unknown) => error);
    const events = await auditStore.list(organizationId);
    return { events, outcome: events[0]?.metadata.outcome, result };
  }

  it("returns verified content to the granted actor and audits it", async () => {
    const { events, outcome, result } = await redeem();
    expect(result).toEqual(content);
    expect(outcome).toBe("allowed");
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(issue().token);
  });

  it("allows retries within the lifetime and expires exclusively", async () => {
    const { expiresAt, token } = issue();
    const expiry = Date.parse(expiresAt);
    expect(expiry - now.getTime()).toBe(300_000);
    for (const at of [now.getTime(), expiry - 1]) {
      const { result } = await redeem({ now: new Date(at), token });
      expect(result).toEqual(content);
    }
    const { outcome } = await redeem({ now: new Date(expiry), token });
    expect(outcome).toBe("denied_expired");
  });

  it("bounds the lifetime", () => {
    const { maximum, minimum } = evidenceDownloadGrantTtl;
    for (const ttlSeconds of [minimum, maximum]) {
      expect(() => issue({ ttlSeconds })).not.toThrow();
    }
    for (const ttlSeconds of [minimum - 1, maximum + 1, 60.5, Number.NaN]) {
      expect(() => issue({ ttlSeconds })).toThrow("out of bounds");
    }
  });

  it("never outlives artifact retention", () => {
    const resource = evidence();
    const retention = Date.parse(resource.artifact.expiresAt);
    expect(
      issue({ evidence: resource, now: new Date(retention - 1000) }).expiresAt,
    ).toBe(resource.artifact.expiresAt);
    expect(() =>
      issue({ evidence: resource, now: new Date(retention) }),
    ).toThrow("not available");
  });

  it("rejects issuance across tenants and beyond the actor's role", () => {
    expect(() =>
      issue({ evidence: evidence({ tenantId: "org-2" }) }),
    ).toThrow("not available");
    const sensitive = evidence({ classification: "sensitive" });
    expect(() => issue({ evidence: sensitive })).toThrow("not available");
    expect(() =>
      issue({ actor: user("user-1", "maintainer"), evidence: sensitive }),
    ).not.toThrow();
  });

  it("limits service accounts to their scope and non-sensitive evidence", () => {
    const service = (scopes: string[]): AuthorizationActor => ({
      kind: "service_account",
      scopes: new Set(scopes),
      serviceAccountId: "service-1",
    });
    const actor = service(["evidence:read"]);
    expect(() => issue({ actor })).not.toThrow();
    expect(() => issue({ actor: service(["run:read"]) })).toThrow();
    expect(() =>
      issue({ actor, evidence: evidence({ classification: "sensitive" }) }),
    ).toThrow();
  });

  it("rejects a different audience, tenant, or artifact with one response", async () => {
    const attempts = [
      await redeem({ actor: user("user-2") }),
      await redeem({
        evidence: evidence({ tenantId: "org-2" }),
        organizationId: "org-2",
      }),
      await redeem({ evidence: evidence({ id: "artifact-2" }) }),
    ];
    expect(attempts.map(({ outcome }) => outcome)).toEqual([
      "denied_audience",
      "denied_cross_tenant",
      "denied_invalid_grant",
    ]);
    for (const { result } of attempts) {
      expect(result).toMatchObject({
        code: "evidence-download-denied",
        extensions: {},
        status: 403,
      });
    }
  });

  it("does not let a service account redeem a user grant with the same id", async () => {
    const { outcome } = await redeem({
      actor: {
        kind: "service_account",
        scopes: new Set(["evidence:read"]),
        serviceAccountId: "user-1",
      },
    });
    expect(outcome).toBe("denied_audience");
  });

  it("rejects tampered, malformed, oversized, and wrongly signed tokens", async () => {
    const [payload, signature] = issue().token.split(".") as [string, string];
    const forged = Buffer.from(
      Buffer.from(payload, "base64url")
        .toString("utf8")
        .replace("user-1", "user-2"),
    ).toString("base64url");
    const rotated = new Uint8Array(32).fill(8);
    for (const token of [
      `${forged}.${signature}`,
      payload,
      "",
      `${"a".repeat(2000)}.${signature}`,
      issue({ signingSecret: rotated }).token,
    ]) {
      const { outcome } = await redeem({ token });
      expect(outcome).toBe("denied_invalid_grant");
    }
  });

  it("rechecks permission when the role changed after issuance", async () => {
    const resource = evidence({ classification: "sensitive" });
    const { token } = issue({
      actor: user("user-1", "maintainer"),
      evidence: resource,
    });
    const { outcome } = await redeem({ evidence: resource, token });
    expect(outcome).toBe("denied_permission");
  });

  it("withholds corrupted, missing, and unreadable content", async () => {
    const corrupted = Uint8Array.from(content).fill(0);
    const stores = {
      denied_not_found: () => Promise.resolve(null),
      failed_integrity: () => Promise.resolve(corrupted),
      failed_unavailable: () => Promise.reject(new Error("offline")),
    };
    for (const [expected, get] of Object.entries(stores)) {
      const { outcome, result } = await redeem({ store: { get } });
      expect(outcome).toBe(expected);
      expect(result).toMatchObject({ code: "evidence-download-denied" });
    }
  });

  it("withholds content when the audit record cannot be written", async () => {
    const auditService = new AuditService({
      append: () => Promise.reject(new Error("audit store offline")),
      list: () => Promise.resolve([]),
    });
    const { result } = await redeem({ auditService });
    expect(result).toBeInstanceOf(Error);
  });

  it("requires a signing secret of at least 32 bytes", () => {
    expect(() => issue({ signingSecret: new Uint8Array(31) })).toThrow(
      "too short",
    );
  });
});
