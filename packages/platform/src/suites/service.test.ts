import { describe, expect, it } from "vitest";
import type { OpaqueId } from "../../../domain/src/index.js";
import type { RampSpecSuiteLock } from "../../../generated/schemas/index.js";
import {
  InMemorySuiteLockService,
  PostgresSuiteLockService,
} from "./service.js";

const organizationId1 = "organization_00000000-0000-4000-8000-000000000001" as OpaqueId<"organization">;
const organizationId2 = "organization_00000000-0000-4000-8000-000000000002" as OpaqueId<"organization">;

const validLockHash1 = "a".repeat(64);
const validLockHash2 = "b".repeat(64);

function createTestLock(
  suiteId: string,
  suiteVersion: string,
  lockHash: string,
): RampSpecSuiteLock {
  return {
    extensions: {},
    lockHash,
    rulePacks: { core: "1.0.0", security: "2.1.0" },
    scenarios: { "scenario.discovery": "1.0.0", "scenario.auth": "1.2.3" },
    schemaVersion: "1.0.0",
    suiteId: suiteId as OpaqueId<"suite">,
    suiteVersion,
  };
}

describe("InMemorySuiteLockService", () => {
  describe("resolveLock", () => {
    it("returns stored lock by hash", async () => {
      const service = new InMemorySuiteLockService();
      const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
      service.insertLock(organizationId1, lock);

      const result = await service.resolveLock(organizationId1, validLockHash1);

      expect(result).toEqual(lock);
    });

    it("returns undefined for non-existent lock", async () => {
      const service = new InMemorySuiteLockService();

      const result = await service.resolveLock(organizationId1, validLockHash1);

      expect(result).toBeUndefined();
    });

    it("returns undefined for wrong organization", async () => {
      const service = new InMemorySuiteLockService();
      const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
      service.insertLock(organizationId1, lock);

      const result = await service.resolveLock(organizationId2, validLockHash1);

      expect(result).toBeUndefined();
    });

    it("isolates locks by organization", async () => {
      const service = new InMemorySuiteLockService();
      const lock1 = createTestLock("suite_1", "1.0.0", validLockHash1);
      const lock2 = createTestLock("suite_2", "2.0.0", validLockHash1);

      service.insertLock(organizationId1, lock1);
      service.insertLock(organizationId2, lock2);

      const result1 = await service.resolveLock(organizationId1, validLockHash1);
      const result2 = await service.resolveLock(organizationId2, validLockHash1);

      expect(result1).toEqual(lock1);
      expect(result2).toEqual(lock2);
      expect(result1).not.toEqual(result2);
    });

    it("stores and retrieves multiple locks per organization", async () => {
      const service = new InMemorySuiteLockService();
      const lock1 = createTestLock("suite_1", "1.0.0", validLockHash1);
      const lock2 = createTestLock("suite_1", "2.0.0", validLockHash2);

      service.insertLock(organizationId1, lock1);
      service.insertLock(organizationId1, lock2);

      const result1 = await service.resolveLock(organizationId1, validLockHash1);
      const result2 = await service.resolveLock(organizationId1, validLockHash2);

      expect(result1).toEqual(lock1);
      expect(result2).toEqual(lock2);
    });
  });
});

describe("PostgresSuiteLockService", () => {
  describe("resolveLock", () => {
    it("returns undefined for non-existent lock", async () => {
      const mockQuery = async () => ({ rows: [] });
      const service = new PostgresSuiteLockService(mockQuery as any);

      const result = await service.resolveLock(organizationId1, validLockHash1);

      expect(result).toBeUndefined();
    });

    it("returns lock from database query result", async () => {
      const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
      const mockQuery = async () => ({
        rows: [{ lock_document: lock }],
      });
      const service = new PostgresSuiteLockService(mockQuery as any);

      const result = await service.resolveLock(organizationId1, validLockHash1);

      expect(result).toEqual(lock);
    });

    it("queries database with correct parameters", async () => {
      const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
      let capturedSql = "";
      let capturedParams: unknown[] = [];

      const mockQuery = async (sql: string, params: readonly unknown[]) => {
        capturedSql = sql;
        capturedParams = [...params];
        return { rows: [{ lock_document: lock }] };
      };

      const service = new PostgresSuiteLockService(mockQuery as any);
      await service.resolveLock(organizationId1, validLockHash1);

      expect(capturedSql).toContain("SELECT lock_document");
      expect(capturedSql).toContain("FROM rampspec.suite_versions");
      expect(capturedSql).toContain("organization_id = $1");
      expect(capturedSql).toContain("lock_hash = $2");
      expect(capturedParams).toEqual([organizationId1, validLockHash1]);
    });

    it("returns first row when multiple rows exist", async () => {
      const lock1 = createTestLock("suite_1", "1.0.0", validLockHash1);
      const lock2 = createTestLock("suite_2", "2.0.0", validLockHash1);

      const mockQuery = async () => ({
        rows: [
          { lock_document: lock1 },
          { lock_document: lock2 },
        ],
      });

      const service = new PostgresSuiteLockService(mockQuery as any);
      const result = await service.resolveLock(organizationId1, validLockHash1);

      expect(result).toEqual(lock1);
    });
  });
});

describe("lock structure validation", () => {
  it("lock contains all required fields", () => {
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);

    expect(lock.schemaVersion).toBe("1.0.0");
    expect(lock.suiteId).toBeTruthy();
    expect(lock.suiteVersion).toBe("1.0.0");
    expect(lock.rulePacks).toBeTruthy();
    expect(lock.scenarios).toBeTruthy();
    expect(lock.lockHash).toBe(validLockHash1);
  });

  it("lock hash is 64 hex characters", () => {
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);

    expect(lock.lockHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("lock version is semantic versioning", () => {
    const lock = createTestLock("suite_1", "1.2.3", validLockHash1);

    expect(lock.suiteVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
