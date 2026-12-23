import { describe, expect, it, beforeEach } from "vitest";
import {
  computeCacheKey,
  createCacheEntry,
  isValidCacheEntry,
  CachedCompiledScenario,
} from "./cache-store.js";

const mockCompiledScenario = {
  id: "scenario.sep-1.discovery",
  timeoutSeconds: 60,
  steps: [{ adapter: "http.get", id: "fetch-toml", ordinal: 0 }],
  requiresSecrets: true,
} as const;

const mockDigest =
  "a".repeat(64);
const mockTenantId = "tenant-123";

describe("cache store", () => {
  describe("computeCacheKey", () => {
    it("computes cache key from valid digest", () => {
      const key = computeCacheKey(mockDigest);
      expect(key).toBe(`scenarios/${mockDigest}`);
    });

    it("rejects invalid digest format", () => {
      expect(() => computeCacheKey("invalid")).toThrow("Invalid digest format.");
      expect(() => computeCacheKey("g".repeat(64))).toThrow(
        "Invalid digest format."
      );
      expect(() => computeCacheKey("a".repeat(63))).toThrow(
        "Invalid digest format."
      );
      expect(() => computeCacheKey("a".repeat(65))).toThrow(
        "Invalid digest format."
      );
    });
  });

  describe("createCacheEntry", () => {
    it("creates cache entry with correct metadata", () => {
      const now = new Date("2024-01-01T00:00:00Z");
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
        now,
      });

      expect(entry.digest).toBe(mockDigest);
      expect(entry.compiled).toEqual(mockCompiledScenario);
      expect(entry.tenantId).toBe(mockTenantId);
      expect(entry.cachedAt).toBe("2024-01-01T00:00:00.000Z");
      expect(entry.expiresAt).toBe("2024-01-08T00:00:00.000Z");
    });

    it("freezes cache entry to prevent mutation", () => {
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
      });

      expect(() => {
        (entry as any).digest = "modified";
      }).toThrow();
    });

    it("validates digest format", () => {
      expect(() =>
        createCacheEntry({
          digest: "invalid",
          compiled: mockCompiledScenario,
          tenantId: mockTenantId,
          retentionDays: 7,
        })
      ).toThrow("Invalid digest format.");
    });

    it("requires tenant ID for cache isolation", () => {
      expect(() =>
        createCacheEntry({
          digest: mockDigest,
          compiled: mockCompiledScenario,
          tenantId: "",
          retentionDays: 7,
        })
      ).toThrow("Tenant ID is required");
    });

    it("validates retention days", () => {
      expect(() =>
        createCacheEntry({
          digest: mockDigest,
          compiled: mockCompiledScenario,
          tenantId: mockTenantId,
          retentionDays: 0,
        })
      ).toThrow("Retention days must be a positive integer");

      expect(() =>
        createCacheEntry({
          digest: mockDigest,
          compiled: mockCompiledScenario,
          tenantId: mockTenantId,
          retentionDays: -1,
        })
      ).toThrow("Retention days must be a positive integer");

      expect(() =>
        createCacheEntry({
          digest: mockDigest,
          compiled: mockCompiledScenario,
          tenantId: mockTenantId,
          retentionDays: 3.14,
        })
      ).toThrow("Retention days must be a positive integer");
    });
  });

  describe("isValidCacheEntry", () => {
    it("validates non-expired cache entry", () => {
      const now = new Date("2024-01-01T00:00:00Z");
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
        now,
      });

      const checkTime = new Date("2024-01-05T00:00:00Z");
      expect(isValidCacheEntry(entry, checkTime)).toBe(true);
    });

    it("invalidates expired cache entry", () => {
      const now = new Date("2024-01-01T00:00:00Z");
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
        now,
      });

      const checkTime = new Date("2024-01-09T00:00:00Z");
      expect(isValidCacheEntry(entry, checkTime)).toBe(false);
    });

    it("invalidates at exact expiration time", () => {
      const now = new Date("2024-01-01T00:00:00Z");
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
        now,
      });

      const checkTime = new Date("2024-01-08T00:00:00.000Z");
      expect(isValidCacheEntry(entry, checkTime)).toBe(false);
    });

    it("handles missing entry gracefully", () => {
      expect(isValidCacheEntry(null as any)).toBe(false);
      expect(isValidCacheEntry(undefined as any)).toBe(false);
      expect(isValidCacheEntry({ expiresAt: null } as any)).toBe(false);
    });

    it("uses current time if not provided", () => {
      const now = new Date();
      const entry = createCacheEntry({
        digest: mockDigest,
        compiled: mockCompiledScenario,
        tenantId: mockTenantId,
        retentionDays: 7,
        now,
      });

      // Entry created with current time should be valid
      expect(isValidCacheEntry(entry)).toBe(true);
    });
  });
});
