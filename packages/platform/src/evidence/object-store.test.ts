import { describe, expect, it } from "vitest";

import { Metrics } from "../observability/metrics.js";
import {
  createArtifact,
  readVerifiedArtifact,
  type StoredArtifact,
} from "./object-store.js";

const now = new Date("2026-12-01T00:00:00.000Z");
const content = new TextEncoder().encode('{"status":"pass"}');
const artifact = createArtifact({
  bytes: content,
  mediaType: "application/json",
  now,
  redactionVersion: "r1",
  retentionDays: 30,
  tenantId: "org-1",
});

function read(
  overrides: {
    readonly artifact?: Partial<StoredArtifact>;
    readonly metrics?: Metrics;
    readonly now?: Date;
    readonly stored?: Uint8Array | null;
    readonly tenantId?: string;
  } = {},
): Promise<Uint8Array> {
  const stored = overrides.stored === undefined ? content : overrides.stored;
  return readVerifiedArtifact({
    artifact: { ...artifact, ...overrides.artifact },
    metrics: overrides.metrics ?? new Metrics(),
    now: overrides.now ?? now,
    store: { get: () => Promise.resolve(stored) },
    tenantId: overrides.tenantId ?? "org-1",
  });
}

it("creates bounded content-addressed artifacts", () => {
  expect(artifact.key).toMatch(/^evidence\//);
});

describe("verified artifact reads", () => {
  it("returns bytes that match the recorded size and checksum", async () => {
    await expect(read()).resolves.toEqual(content);
  });

  it("verifies empty artifacts", async () => {
    const empty = createArtifact({
      bytes: new Uint8Array(),
      mediaType: "text/plain",
      now,
      redactionVersion: "r1",
      retentionDays: 1,
      tenantId: "org-1",
    });
    await expect(
      read({ artifact: empty, stored: new Uint8Array() }),
    ).resolves.toHaveLength(0);
  });

  it("rejects same-length corruption and truncation", async () => {
    const corrupted = Uint8Array.from(content);
    corrupted[0] = corrupted[0]! ^ 1;
    await expect(read({ stored: corrupted })).rejects.toMatchObject({
      reason: "checksum_mismatch",
    });
    await expect(read({ stored: content.slice(1) })).rejects.toMatchObject({
      reason: "size_mismatch",
    });
  });

  it("reports foreign-tenant and missing objects identically", async () => {
    const foreign = await read({ tenantId: "org-2" }).catch((e: unknown) => e);
    const missing = await read({ stored: null }).catch((e: unknown) => e);
    expect(foreign).toMatchObject({ reason: "not_found" });
    expect(foreign).toEqual(missing);
  });

  it("treats the expiry instant as expired", async () => {
    const expiry = Date.parse(artifact.expiresAt);
    await expect(read({ now: new Date(expiry - 1) })).resolves.toEqual(content);
    await expect(read({ now: new Date(expiry) })).rejects.toMatchObject({
      reason: "expired",
    });
  });

  it.each([
    { key: "evidence/../secrets" },
    { contentHash: "not-a-hash" },
    { bytes: 10_000_001 },
    { bytes: -1 },
    { expiresAt: "never" },
  ])("rejects the invalid reference %o before reading", async (invalid) => {
    await expect(read({ artifact: invalid })).rejects.toMatchObject({
      reason: "invalid_reference",
    });
  });

  it("hides store errors and counts outcomes", async () => {
    const metrics = new Metrics();
    const error: unknown = await readVerifiedArtifact({
      artifact,
      metrics,
      now,
      store: {
        get: () => Promise.reject(new Error("https://key:pass@store.test")),
      },
      tenantId: "org-1",
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: "store_unavailable" });
    expect(String(error)).not.toContain("store.test");
    expect((error as Error).cause).toBeUndefined();

    await read({ metrics });
    expect(metrics.toPrometheusText()).toContain("outcome=store_unavailable");
    expect(metrics.toPrometheusText()).toContain("outcome=verified");
  });

  it("does not expose the store's own buffer", async () => {
    const shared = Uint8Array.from(content);
    const bytes = await read({ stored: shared });
    shared.fill(0);
    expect(bytes).toEqual(content);
  });
});
