import { createHash } from "node:crypto";

import { defaultMetrics, type Metrics } from "../observability/metrics.js";

/** Largest artifact the store accepts and a verified read will return. */
export const maxArtifactBytes = 10_000_000;

export type StoredArtifact = { key: string; contentHash: string; mediaType: string; bytes: number; tenantId: string; expiresAt: string; redactionVersion: string };
export function createArtifact(input: { tenantId: string; bytes: Uint8Array; mediaType: string; retentionDays: number; redactionVersion: string; now?: Date }): StoredArtifact { if (!input.mediaType || input.bytes.byteLength > maxArtifactBytes) throw new Error("Artifact violates storage limits."); const hash = createHash("sha256").update(input.bytes).digest("hex"); const now = input.now ?? new Date(); const expiry = new Date(now.getTime() + input.retentionDays * 86_400_000); return { key: `evidence/${hash}`, contentHash: hash, mediaType: input.mediaType, bytes: input.bytes.byteLength, tenantId: input.tenantId, expiresAt: expiry.toISOString(), redactionVersion: input.redactionVersion }; }

export interface ArtifactObjectReader {
  get(key: string): Promise<Uint8Array | null>;
}

export type ArtifactReadFailure =
  | "checksum_mismatch"
  | "expired"
  | "invalid_reference"
  | "not_found"
  | "size_mismatch"
  | "store_unavailable";

/** Carries only a reason code: never object keys, hashes, or content. */
export class ArtifactReadError extends Error {
  public constructor(public readonly reason: ArtifactReadFailure) {
    super(`Artifact read rejected: ${reason}.`);
    this.name = "ArtifactReadError";
  }
}

/**
 * Read an artifact and return its bytes only when they match the size and
 * SHA-256 recorded at capture. Reports and downloads must read stored
 * evidence through this function rather than calling the store directly.
 *
 * An artifact owned by another tenant is reported as `not_found`, so callers
 * cannot probe for its existence. Expiry is exclusive: an artifact read at
 * exactly `expiresAt` is expired.
 */
export async function readVerifiedArtifact(input: {
  readonly artifact: StoredArtifact;
  readonly metrics?: Metrics;
  readonly now?: Date;
  readonly store: ArtifactObjectReader;
  readonly tenantId: string;
}): Promise<Uint8Array> {
  const metrics = input.metrics ?? defaultMetrics;
  try {
    const bytes = await readAndVerify(input);
    metrics.increment("evidence_artifact_reads_total", { outcome: "verified" });
    return bytes;
  } catch (error) {
    metrics.increment("evidence_artifact_reads_total", {
      outcome:
        error instanceof ArtifactReadError ? error.reason : "internal_error",
    });
    throw error;
  }
}

async function readAndVerify(input: {
  readonly artifact: StoredArtifact;
  readonly now?: Date;
  readonly store: ArtifactObjectReader;
  readonly tenantId: string;
}): Promise<Uint8Array> {
  const { artifact } = input;
  if (!input.tenantId || artifact.tenantId !== input.tenantId) {
    throw new ArtifactReadError("not_found");
  }
  const expiresAt = Date.parse(artifact.expiresAt);
  if (
    !/^[0-9a-f]{64}$/u.test(artifact.contentHash) ||
    artifact.key !== `evidence/${artifact.contentHash}` ||
    !Number.isInteger(artifact.bytes) ||
    artifact.bytes < 0 ||
    artifact.bytes > maxArtifactBytes ||
    Number.isNaN(expiresAt)
  ) {
    throw new ArtifactReadError("invalid_reference");
  }
  if (expiresAt <= (input.now ?? new Date()).getTime()) {
    throw new ArtifactReadError("expired");
  }

  let stored: Uint8Array | null;
  try {
    stored = await input.store.get(artifact.key);
  } catch {
    // Store errors can contain endpoints or credentials, so drop the cause.
    throw new ArtifactReadError("store_unavailable");
  }
  if (!stored) throw new ArtifactReadError("not_found");
  if (stored.byteLength !== artifact.bytes) {
    throw new ArtifactReadError("size_mismatch");
  }
  // Hash a private copy: a store that reuses its buffer cannot change the
  // bytes between verification and use.
  const bytes = Uint8Array.from(stored);
  if (
    createHash("sha256").update(bytes).digest("hex") !== artifact.contentHash
  ) {
    throw new ArtifactReadError("checksum_mismatch");
  }
  return bytes;
}
