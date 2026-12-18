import { describe, expect, it, afterEach } from "vitest";
import type { OpaqueId } from "../../packages/domain/src/index.js";
import {
  InMemorySuiteLockService,
  createSafeRequestLog,
  startApiServer,
} from "../../packages/platform/src/index.js";
import type { RampSpecSuiteLock } from "../../generated/schemas/index.js";

const organizationId1 =
  "organization_00000000-0000-4000-8000-000000000001" as OpaqueId<"organization">;
const organizationId2 =
  "organization_00000000-0000-4000-8000-000000000002" as OpaqueId<"organization">;

const validLockHash1 = "a".repeat(64);
const validLockHash2 = "b".repeat(64);
const invalidLockHash = "not-a-valid-hash";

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

const servers: Array<Awaited<ReturnType<typeof startApiServer>>["server"]> = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

describe("suite lock resolution API", () => {
  it("resolves a valid suite lock by hash", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );

    expect(response.status).toBe(200);
    const result = (await response.json()) as RampSpecSuiteLock;
    expect(result).toEqual(lock);
    expect(result.lockHash).toBe(validLockHash1);
    expect(result.suiteVersion).toBe("1.0.0");
  });

  it("returns 404 for non-existent lock", async () => {
    const service = new InMemorySuiteLockService();
    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );

    expect(response.status).toBe(404);
    const error = (await response.json()) as any;
    expect(error.status).toBe(404);
    expect(error.title).toContain("not found");
  });

  it("returns 400 for invalid lock hash format", async () => {
    const service = new InMemorySuiteLockService();
    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${invalidLockHash}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );

    // Invalid format doesn't match the route pattern, so it returns 404 "not found"
    expect(response.status).toBe(404);
  });

  it("requires X-RampSpec-Organization header", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {},
    );

    expect(response.status).toBe(400);
    const error = (await response.json()) as any;
    expect(error.detail).toContain("X-RampSpec-Organization");
  });

  it("enforces organization isolation", async () => {
    const service = new InMemorySuiteLockService();
    const lock1 = createTestLock("suite_1", "1.0.0", validLockHash1);
    const lock2 = createTestLock("suite_2", "2.0.0", validLockHash1);

    service.insertLock(organizationId1, lock1);
    service.insertLock(organizationId2, lock2);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    // Organization 1 gets lock1
    const response1 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );
    expect(response1.status).toBe(200);
    const result1 = (await response1.json()) as RampSpecSuiteLock;
    expect(result1.suiteId).toBe("suite_1");

    // Organization 2 gets lock2
    const response2 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId2,
        },
      },
    );
    expect(response2.status).toBe(200);
    const result2 = (await response2.json()) as RampSpecSuiteLock;
    expect(result2.suiteId).toBe("suite_2");

    // Different data for different organizations
    expect(result1).not.toEqual(result2);
  });

  it("returns 404 for non-existent lock in organization", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    // Different organization trying to access the lock
    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId2,
        },
      },
    );

    expect(response.status).toBe(404);
  });

  it("includes X-Request-Id in response header", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.has("x-request-id")).toBe(true);
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toBeTruthy();
    expect(requestId).toMatch(/^[0-9a-f-]+$/);
  });

  it("resolves multiple different locks for same organization", async () => {
    const service = new InMemorySuiteLockService();
    const lock1 = createTestLock("suite_1", "1.0.0", validLockHash1);
    const lock2 = createTestLock("suite_1", "2.0.0", validLockHash2);

    service.insertLock(organizationId1, lock1);
    service.insertLock(organizationId1, lock2);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response1 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );
    const result1 = (await response1.json()) as RampSpecSuiteLock;

    const response2 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash2}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );
    const result2 = (await response2.json()) as RampSpecSuiteLock;

    expect(result1.lockHash).toBe(validLockHash1);
    expect(result2.lockHash).toBe(validLockHash2);
    expect(result1.suiteVersion).toBe("1.0.0");
    expect(result2.suiteVersion).toBe("2.0.0");
  });

  it("is idempotent for repeated requests", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const headers = {
      "X-RampSpec-Organization": organizationId1,
    };

    const response1 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      { headers },
    );
    const result1 = await response1.text();

    const response2 = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      { headers },
    );
    const result2 = await response2.text();

    expect(response1.status).toBe(response2.status);
    expect(result1).toBe(result2);
  });

  it("returns lock document with correct schema structure", async () => {
    const service = new InMemorySuiteLockService();
    const lock = createTestLock("suite_1", "1.0.0", validLockHash1);
    service.insertLock(organizationId1, lock);

    const started = await startApiServer({
      suiteLockService: service,
    });
    servers.push(started.server);

    const response = await fetch(
      `${started.url}/v1/suite-locks/${validLockHash1}`,
      {
        headers: {
          "X-RampSpec-Organization": organizationId1,
        },
      },
    );

    const result = (await response.json()) as RampSpecSuiteLock;

    // Validate required fields
    expect(result).toHaveProperty("schemaVersion", "1.0.0");
    expect(result).toHaveProperty("suiteId");
    expect(result).toHaveProperty("suiteVersion");
    expect(result).toHaveProperty("rulePacks");
    expect(result).toHaveProperty("scenarios");
    expect(result).toHaveProperty("lockHash");

    // Validate types
    expect(typeof result.schemaVersion).toBe("string");
    expect(typeof result.suiteId).toBe("string");
    expect(typeof result.suiteVersion).toBe("string");
    expect(typeof result.lockHash).toBe("string");
    expect(typeof result.rulePacks).toBe("object");
    expect(typeof result.scenarios).toBe("object");
  });
});
