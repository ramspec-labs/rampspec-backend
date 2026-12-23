import { CompiledScenario, ScenarioInput } from "./compiler.js";

/**
 * Cache entry for a compiled scenario, keyed by digest (SHA-256 hash of scenario input).
 * Bounded storage through retention policy and tenant isolation.
 */
export interface CachedCompiledScenario {
  readonly digest: string;
  readonly compiled: CompiledScenario;
  readonly tenantId: string;
  readonly cachedAt: string;
  readonly expiresAt: string;
}

/**
 * Compute cache key from scenario digest.
 * Keys follow the pattern: scenarios/[digest]
 */
export function computeCacheKey(digest: string): string {
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("Invalid digest format.");
  }
  return `scenarios/${digest}`;
}

/**
 * Create a cache entry for a compiled scenario with tenant isolation and retention.
 * Returns a cache entry with metadata for storage.
 */
export function createCacheEntry(input: {
  digest: string;
  compiled: CompiledScenario;
  tenantId: string;
  retentionDays: number;
  now?: Date;
}): CachedCompiledScenario {
  if (!/^[a-f0-9]{64}$/.test(input.digest)) {
    throw new Error("Invalid digest format.");
  }
  if (!input.tenantId) {
    throw new Error("Tenant ID is required for cache isolation.");
  }
  if (!Number.isInteger(input.retentionDays) || input.retentionDays < 1) {
    throw new Error("Retention days must be a positive integer.");
  }

  const now = input.now ?? new Date();
  const expiry = new Date(now.getTime() + input.retentionDays * 86_400_000);

  return Object.freeze({
    digest: input.digest,
    compiled: input.compiled,
    tenantId: input.tenantId,
    cachedAt: now.toISOString(),
    expiresAt: expiry.toISOString(),
  });
}

/**
 * Validate a cache entry for expiration and format.
 * Returns true if the cache entry is still valid.
 */
export function isValidCacheEntry(
  entry: CachedCompiledScenario,
  now?: Date
): boolean {
  if (!entry || !entry.expiresAt) {
    return false;
  }
  const currentTime = now ?? new Date();
  const expiryTime = new Date(entry.expiresAt);
  return currentTime < expiryTime;
}
