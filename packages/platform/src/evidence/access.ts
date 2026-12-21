import { createHmac, timingSafeEqual } from "node:crypto";

import { DomainError } from "../../../domain/src/index.js";
import type { AuditService } from "../audit/service.js";
import {
  authorizationActorId,
  authorize,
  type AuthorizationActor,
} from "../auth/authorization.js";
import type { Metrics } from "../observability/metrics.js";
import {
  ArtifactReadError,
  readVerifiedArtifact,
  type ArtifactObjectReader,
  type StoredArtifact,
} from "./object-store.js";

export type EvidenceClassification =
  | "internal"
  | "prohibited_quarantine"
  | "public"
  | "sensitive";

export function classifyEvidence(input: {
  readonly mediaType: string;
  readonly containsCredentials: boolean;
  readonly requestedPublic: boolean;
}): EvidenceClassification {
  if (input.containsCredentials) return "prohibited_quarantine";
  if (input.requestedPublic && input.mediaType.startsWith("application/"))
    return "public";
  return input.mediaType.startsWith("text/") ? "internal" : "sensitive";
}

export function canReadEvidence(
  role: "admin" | "auditor" | "maintainer" | "owner" | "runner" | "viewer",
  classification: EvidenceClassification,
  raw = false,
): boolean {
  if (classification === "prohibited_quarantine") return role === "owner";
  if (raw && !["owner", "admin", "auditor"].includes(role)) return false;
  return (
    classification !== "sensitive" ||
    ["owner", "admin", "auditor", "maintainer"].includes(role)
  );
}

export type EvidenceDownloadOutcome =
  | "allowed"
  | "denied_audience"
  | "denied_cross_tenant"
  | "denied_expired"
  | "denied_invalid_grant"
  | "denied_not_found"
  | "denied_permission"
  | "failed_integrity"
  | "failed_unavailable";

export interface AuditEvidenceDownloadInput {
  readonly actorId: string;
  readonly actorType?: "service_account" | "system" | "user";
  readonly auditService: AuditService;
  readonly evidenceId: string;
  readonly organizationId: string;
  readonly outcome: EvidenceDownloadOutcome;
  readonly requestId: string;
  readonly traceId?: string;
}

export async function auditEvidenceDownload(
  input: AuditEvidenceDownloadInput,
): Promise<void> {
  await input.auditService.record({
    action: "evidence.download",
    actorId: input.actorId,
    actorType: input.actorType ?? "user",
    metadata: {
      evidenceId: input.evidenceId,
      outcome: input.outcome,
    },
    organizationId: input.organizationId,
    requestId: input.requestId,
    targetId: input.evidenceId,
    targetType: "evidence",
    ...(input.traceId ? { traceId: input.traceId } : {}),
  });
}

/** Bounds and default lifetime of an evidence download grant, in seconds. */
export const evidenceDownloadGrantTtl = {
  default: 300,
  maximum: 900,
  minimum: 30,
} as const;

const minimumSigningSecretBytes = 32;
const maximumGrantTokenLength = 1024;
const grantDomain = "rampspec.evidence-download.v1";

export interface EvidenceResource {
  readonly artifact: StoredArtifact;
  readonly classification: EvidenceClassification;
  readonly id: string;
}

export interface EvidenceDownloadGrant {
  readonly expiresAt: string;
  /** Bearer credential: never log it or store it in audit metadata. */
  readonly token: string;
}

interface GrantClaims {
  /** The only actor that may redeem the grant. */
  readonly aud: string;
  readonly evidenceId: string;
  /** Expiry in epoch milliseconds, exclusive. */
  readonly exp: number;
  readonly organizationId: string;
}

function downloadDenied(): DomainError {
  // One response for every cause, so callers cannot tell a foreign or unknown
  // artifact from an expired grant. The audit record keeps the reason.
  return new DomainError({
    code: "evidence-download-denied",
    detail: "The evidence download is not available.",
    status: 403,
    title: "Evidence Download Denied",
  });
}

function requireSigningSecret(secret: Uint8Array): void {
  if (secret.byteLength < minimumSigningSecretBytes) {
    throw new RangeError("Evidence grant signing secret is too short.");
  }
}

function signGrant(payload: string, secret: Uint8Array): Buffer {
  return createHmac("sha256", secret)
    .update(`${grantDomain}.${payload}`, "utf8")
    .digest();
}

function parseGrant(
  token: string,
  secret: Uint8Array,
): GrantClaims | undefined {
  if (token.length > maximumGrantTokenLength) return undefined;
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/u.exec(token);
  if (!match?.[1] || !match[2]) return undefined;
  const expected = signGrant(match[1], secret);
  const provided = Buffer.from(match[2], "base64url");
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    return undefined;
  }
  // The signature proves this service serialized the claims.
  return JSON.parse(
    Buffer.from(match[1], "base64url").toString("utf8"),
  ) as GrantClaims;
}

function evidenceAccessOutcome(
  actor: AuthorizationActor,
  organizationId: string,
  evidence: EvidenceResource,
): EvidenceDownloadOutcome {
  if (!organizationId || evidence.artifact.tenantId !== organizationId) {
    return "denied_cross_tenant";
  }
  try {
    authorize({
      action: "evidence.read",
      actor,
      organizationId,
      resourceOrganizationId: evidence.artifact.tenantId,
    });
  } catch (error) {
    if (error instanceof DomainError) return "denied_permission";
    throw error;
  }
  // Service accounts have no role; give them the least-privileged reader.
  const role = actor.kind === "user" ? actor.role : "runner";
  return canReadEvidence(role, evidence.classification)
    ? "allowed"
    : "denied_permission";
}

/**
 * Issue a download grant for one artifact, one tenant, and the requesting
 * actor. The grant never outlives the artifact's own retention expiry.
 */
export function issueEvidenceDownloadGrant(input: {
  readonly actor: AuthorizationActor;
  readonly evidence: EvidenceResource;
  readonly now?: Date;
  readonly organizationId: string;
  readonly signingSecret: Uint8Array;
  readonly ttlSeconds?: number;
}): EvidenceDownloadGrant {
  requireSigningSecret(input.signingSecret);
  const ttlSeconds = input.ttlSeconds ?? evidenceDownloadGrantTtl.default;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < evidenceDownloadGrantTtl.minimum ||
    ttlSeconds > evidenceDownloadGrantTtl.maximum
  ) {
    throw new RangeError("Evidence grant lifetime is out of bounds.");
  }
  const now = (input.now ?? new Date()).getTime();
  const exp = Math.min(
    now + ttlSeconds * 1000,
    Date.parse(input.evidence.artifact.expiresAt),
  );
  if (
    evidenceAccessOutcome(
      input.actor,
      input.organizationId,
      input.evidence,
    ) !== "allowed" ||
    !(exp > now)
  ) {
    throw downloadDenied();
  }
  const claims: GrantClaims = {
    aud: `${input.actor.kind}:${authorizationActorId(input.actor)}`,
    evidenceId: input.evidence.id,
    exp,
    organizationId: input.organizationId,
  };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url",
  );
  const token = `${payload}.${signGrant(payload, input.signingSecret).toString("base64url")}`;
  if (token.length > maximumGrantTokenLength) {
    throw new RangeError("Evidence grant identifiers are too long.");
  }
  return Object.freeze({ expiresAt: new Date(exp).toISOString(), token });
}

function grantOutcome(input: {
  readonly actor: AuthorizationActor;
  readonly evidence: EvidenceResource;
  readonly now: Date;
  readonly organizationId: string;
  readonly signingSecret: Uint8Array;
  readonly token: string;
}): EvidenceDownloadOutcome {
  const claims = parseGrant(input.token, input.signingSecret);
  if (!claims) return "denied_invalid_grant";
  if (claims.organizationId !== input.organizationId) {
    return "denied_cross_tenant";
  }
  if (
    claims.aud !== `${input.actor.kind}:${authorizationActorId(input.actor)}`
  ) {
    return "denied_audience";
  }
  if (claims.evidenceId !== input.evidence.id) return "denied_invalid_grant";
  if (claims.exp <= input.now.getTime()) return "denied_expired";
  // Permissions can change after issuance, so check them again.
  return evidenceAccessOutcome(
    input.actor,
    input.organizationId,
    input.evidence,
  );
}

/**
 * Redeem a download grant. Returns content only when the grant is valid for
 * this actor, tenant, and artifact, the actor may still read the evidence,
 * the stored bytes pass integrity verification, and the audit record was
 * written. A grant can be redeemed again until it expires, which keeps
 * interrupted downloads retryable; every attempt is audited.
 */
export async function downloadEvidence(input: {
  readonly actor: AuthorizationActor;
  readonly auditService: AuditService;
  readonly evidence: EvidenceResource;
  readonly metrics?: Metrics;
  readonly now?: Date;
  readonly organizationId: string;
  readonly requestId: string;
  readonly signingSecret: Uint8Array;
  readonly store: ArtifactObjectReader;
  readonly token: string;
  readonly traceId?: string;
}): Promise<Uint8Array> {
  requireSigningSecret(input.signingSecret);
  const now = input.now ?? new Date();
  let outcome = grantOutcome({ ...input, now });
  let bytes: Uint8Array | undefined;
  if (outcome === "allowed") {
    try {
      bytes = await readVerifiedArtifact({
        artifact: input.evidence.artifact,
        ...(input.metrics ? { metrics: input.metrics } : {}),
        now,
        store: input.store,
        tenantId: input.organizationId,
      });
    } catch (error) {
      if (!(error instanceof ArtifactReadError)) throw error;
      outcome = readFailureOutcomes[error.reason];
    }
  }
  await auditEvidenceDownload({
    actorId: authorizationActorId(input.actor),
    actorType: input.actor.kind,
    auditService: input.auditService,
    evidenceId: input.evidence.id,
    organizationId: input.organizationId,
    outcome,
    requestId: input.requestId,
    ...(input.traceId ? { traceId: input.traceId } : {}),
  });
  if (!bytes) throw downloadDenied();
  return bytes;
}

const readFailureOutcomes: Readonly<
  Record<ArtifactReadError["reason"], EvidenceDownloadOutcome>
> = {
  checksum_mismatch: "failed_integrity",
  expired: "denied_expired",
  invalid_reference: "failed_integrity",
  not_found: "denied_not_found",
  size_mismatch: "failed_integrity",
  store_unavailable: "failed_unavailable",
};
