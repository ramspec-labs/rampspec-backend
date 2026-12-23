import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  knownNetworkPassphrases,
  ReloadableConfig,
} from "../../../packages/platform/src/index.js";
import {
  JsonRunRepository,
  readConfigFile,
  ReferenceRunExecutor,
  startApiServer,
} from "./server.js";

const ids = {
  organization: "organization_00000000-0000-4000-8000-000000000001",
  project: "project_00000000-0000-4000-8000-000000000002",
  suite: "suite_00000000-0000-4000-8000-000000000003",
  target: "target_00000000-0000-4000-8000-000000000004",
} as const;

const servers: Array<Awaited<ReturnType<typeof startApiServer>>["server"]> = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

describe("reference run API", () => {
  it("persists an idempotent SEP-1 capability run and report", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const file = join(directory, "runs.json");
    const clock = () => new Date("2026-11-09T16:00:00.000Z");
    const executor = new ReferenceRunExecutor(new JsonRunRepository(file), {
      allowedOrigins: ["https://anchor.example"],
      clock,
      fetcher: () =>
        Promise.resolve(
          new Response(null, {
            headers: { "x-stellar-toml-version": "SEP-0001" },
            status: 200,
          }),
        ),
    });
    const started = await startApiServer({ executor, port: 0 });
    servers.push(started.server);

    const request = {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "reviewer-reference-run-0001",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify({
        projectId: ids.project,
        suiteId: ids.suite,
        suiteVersion: "1.0.0",
        targetId: ids.target,
        targetOrigin: "https://anchor.example",
      }),
      method: "POST",
    } as const;
    const created = await fetch(`${started.url}/v1/reference-runs`, request);
    expect(created.status).toBe(201);
    const first = (await created.json()) as {
      run: { id: string };
      report: { summary: { passed: number } };
    };
    expect(first.report.summary.passed).toBe(2);

    const retried = await fetch(`${started.url}/v1/reference-runs`, request);
    expect(((await retried.json()) as { run: { id: string } }).run.id).toBe(
      first.run.id,
    );

    const restarted = new ReferenceRunExecutor(new JsonRunRepository(file), {
      clock,
    });
    expect(
      (await restarted.find(ids.organization, first.run.id))?.report?.summary
        .passed,
    ).toBe(2);
    expect(
      await restarted.find(
        "organization_00000000-0000-4000-8000-000000000099",
        first.run.id,
      ),
    ).toBeUndefined();
  });

  it("provides a status endpoint for polling run state without the full report", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const file = join(directory, "runs.json");
    const clock = () => new Date("2026-11-09T16:00:00.000Z");
    const executor = new ReferenceRunExecutor(new JsonRunRepository(file), {
      allowedOrigins: ["https://anchor.example"],
      clock,
      fetcher: () =>
        Promise.resolve(
          new Response(null, {
            headers: { "x-stellar-toml-version": "SEP-0001" },
            status: 200,
          }),
        ),
    });
    const started = await startApiServer({ executor, port: 0 });
    servers.push(started.server);

    const request = {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "reviewer-reference-run-status-0001",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify({
        projectId: ids.project,
        suiteId: ids.suite,
        suiteVersion: "1.0.0",
        targetId: ids.target,
        targetOrigin: "https://anchor.example",
      }),
      method: "POST",
    } as const;
    const created = await fetch(`${started.url}/v1/reference-runs`, request);
    const run = (await created.json()) as { run: { id: string } };

    const statusResponse = await fetch(
      `${started.url}/v1/reference-runs/${run.run.id}/status`,
      {
        headers: {
          "X-RampSpec-Organization": ids.organization,
        },
      },
    );
    expect(statusResponse.status).toBe(200);
    const status = (await statusResponse.json()) as {
      id: string;
      state: string;
      createdAt: string;
      completedAt?: string;
    };
    expect(status.id).toBe(run.run.id);
    expect(status.state).toBe("completed");
    expect(status.createdAt).toBe("2026-11-09T16:00:00.000Z");
    expect(status.completedAt).toBeDefined();
  });

  it("rejects status requests without organization header", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const statusResponse = await fetch(
      `${started.url}/v1/reference-runs/run_00000000-0000-4000-8000-000000000001/status`,
    );
    expect(statusResponse.status).toBe(400);
    expect(await statusResponse.json()).toMatchObject({
      title: "Request rejected",
    });
  });

  it("returns not found for cross-tenant status requests", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const file = join(directory, "runs.json");
    const clock = () => new Date("2026-11-09T16:00:00.000Z");
    const executor = new ReferenceRunExecutor(new JsonRunRepository(file), {
      allowedOrigins: ["https://anchor.example"],
      clock,
      fetcher: () =>
        Promise.resolve(
          new Response(null, {
            headers: { "x-stellar-toml-version": "SEP-0001" },
            status: 200,
          }),
        ),
    });
    const started = await startApiServer({ executor, port: 0 });
    servers.push(started.server);

    const request = {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "reviewer-reference-run-status-cross-tenant",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify({
        projectId: ids.project,
        suiteId: ids.suite,
        suiteVersion: "1.0.0",
        targetId: ids.target,
        targetOrigin: "https://anchor.example",
      }),
      method: "POST",
    } as const;
    const created = await fetch(`${started.url}/v1/reference-runs`, request);
    const run = (await created.json()) as { run: { id: string } };

    const statusResponse = await fetch(
      `${started.url}/v1/reference-runs/${run.run.id}/status`,
      {
        headers: {
          "X-RampSpec-Organization":
            "organization_00000000-0000-4000-8000-000000000099",
        },
      },
    );
    expect(statusResponse.status).toBe(404);
    expect(await statusResponse.json()).toMatchObject({
      status: 404,
      title: "Run not found",
    });
  });

  it("returns not found for unknown run IDs in status endpoint", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const statusResponse = await fetch(
      `${started.url}/v1/reference-runs/run_00000000-0000-4000-8000-000000000001/status`,
      {
        headers: {
          "X-RampSpec-Organization": ids.organization,
        },
      },
    );
    expect(statusResponse.status).toBe(404);
    expect(await statusResponse.json()).toMatchObject({
      status: 404,
      title: "Run not found",
    });
  });

  it("rejects insecure targets and oversized trust assumptions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);
    const response = await fetch(`${started.url}/v1/reference-runs`, {
      body: JSON.stringify({
        projectId: ids.project,
        suiteId: ids.suite,
        suiteVersion: "1.0.0",
        targetId: ids.target,
        targetOrigin: "http://unsafe.example",
      }),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "reviewer-reference-run-0002",
        "X-RampSpec-Organization": ids.organization,
      },
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ title: "Request rejected" });
  });

  it("rejects HTTPS targets outside the configured allowlist", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const executor = new ReferenceRunExecutor(
      new JsonRunRepository(join(directory, "runs.json")),
      { allowedOrigins: ["https://anchor.example"] },
    );
    const started = await startApiServer({ executor, port: 0 });
    servers.push(started.server);
    const response = await fetch(`${started.url}/v1/reference-runs`, {
      body: JSON.stringify({
        projectId: ids.project,
        suiteId: ids.suite,
        suiteVersion: "1.0.0",
        targetId: ids.target,
        targetOrigin: "https://metadata.internal",
      }),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "reviewer-reference-run-0003",
        "X-RampSpec-Organization": ids.organization,
      },
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      detail: "Target origin is not approved for reference runs.",
    });
  });

  it("serves liveness at /health and dependency readiness at /ready", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
      readinessChecks: [
        { check: () => Promise.resolve(true), name: "database" },
        { check: () => Promise.resolve(true), name: "objectStore" },
        { check: () => Promise.resolve(true), name: "scheduler" },
        { check: () => Promise.resolve(true), name: "signing" },
      ],
    });
    servers.push(started.server);

    const healthRes = await fetch(`${started.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ status: "ok" });

    const readyRes = await fetch(`${started.url}/ready`);
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as {
      checks: Record<string, boolean>;
      components: Record<string, { ready: boolean; status: string }>;
      status: string;
    };
    expect(readyBody.status).toBe("ready");
    expect(readyBody.components.database?.ready).toBe(true);
    expect(readyBody.components.objectStore?.ready).toBe(true);
    expect(readyBody.components.scheduler?.ready).toBe(true);
    expect(readyBody.components.signing?.ready).toBe(true);
  });

  it("returns 503 from /ready when a component is unavailable", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
      readinessChecks: [
        { check: () => Promise.resolve(true), name: "database" },
        { check: () => Promise.reject(new Error("s3-failure")), name: "objectStore" },
        { check: () => Promise.resolve(true), name: "scheduler" },
        { check: () => Promise.resolve(true), name: "signing" },
      ],
    });
    servers.push(started.server);

    const readyRes = await fetch(`${started.url}/ready`);
    expect(readyRes.status).toBe(503);
    const body = (await readyRes.json()) as { status: string; components: Record<string, { ready: boolean }> };
    expect(body.status).toBe("not_ready");
    expect(body.components.objectStore?.ready).toBe(false);
  });

  it("validates a correct scenario", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const scenario = {
      schemaVersion: "1.0.0",
      id: "scenario.sep-1.discovery",
      version: "1.0.0",
      sep: "SEP-0001",
      parameters: {},
      safety: {
        allowPubnet: false,
        mutatesState: false,
        requiresSecrets: true,
        timeoutSeconds: 60,
      },
      steps: [{ id: "fetch-toml", adapter: "http.get" }],
    };

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify(scenario),
      method: "POST",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { valid: boolean; diagnostics: unknown[] };
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toHaveLength(0);
  });

  it("rejects scenario validation without organization header", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: "scenario.test" }),
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      title: "Request rejected",
    });
  });

  it("validates multiple errors in a single response", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const scenario = {
      schemaVersion: "2.0.0",
      id: "invalid",
      version: "invalid",
      sep: "INVALID",
      parameters: "not-object",
      safety: "not-object",
      steps: [],
    };

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify(scenario),
      method: "POST",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { valid: boolean; diagnostics: Array<{ severity: string }> };
    expect(result.valid).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(1);
    expect(result.diagnostics.every((d) => d.severity === "error")).toBe(true);
  });

  it("rejects semantic violation: mutating pubnet scenarios", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const scenario = {
      schemaVersion: "1.0.0",
      id: "scenario.sep-1.discovery",
      version: "1.0.0",
      sep: "SEP-0001",
      parameters: {},
      safety: {
        allowPubnet: true,
        mutatesState: true,
        requiresSecrets: false,
        timeoutSeconds: 60,
      },
      steps: [{ id: "fetch-toml", adapter: "http.get" }],
    };

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify(scenario),
      method: "POST",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      valid: boolean;
      diagnostics: Array<{ message: string }>;
    };
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("policy review"))).toBe(
      true
    );
  });

  it("rejects duplicate step ids", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const scenario = {
      schemaVersion: "1.0.0",
      id: "scenario.sep-1.discovery",
      version: "1.0.0",
      sep: "SEP-0001",
      parameters: {},
      safety: {
        allowPubnet: false,
        mutatesState: false,
        requiresSecrets: true,
        timeoutSeconds: 60,
      },
      steps: [
        { id: "fetch", adapter: "http.get" },
        { id: "fetch", adapter: "json.parse" },
      ],
    };

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify(scenario),
      method: "POST",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      valid: boolean;
      diagnostics: Array<{ message: string }>;
    };
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("Duplicate"))).toBe(
      true
    );
  });

  it("rejects payload exceeding size budget", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);

    const largeScenario = {
      schemaVersion: "1.0.0",
      id: "scenario.sep-1.discovery",
      version: "1.0.0",
      sep: "SEP-0001",
      parameters: { data: "x".repeat(1000000) },
      safety: {
        allowPubnet: false,
        mutatesState: false,
        requiresSecrets: true,
        timeoutSeconds: 60,
      },
      steps: [{ id: "fetch-toml", adapter: "http.get" }],
    };

    const response = await fetch(`${started.url}/v1/scenarios/validate`, {
      headers: {
        "Content-Type": "application/json",
        "X-RampSpec-Organization": ids.organization,
      },
      body: JSON.stringify(largeScenario),
      method: "POST",
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      title: "Payload Too Large",
      status: 413,
    });
  });

  it("emits privacy-safe structured request logs without sensitive fields", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const logs: unknown[] = [];
    const started = await startApiServer({
      dataFile: join(directory, "runs.json"),
      onLog: (entry) => logs.push(entry),
      port: 0,
    });
    servers.push(started.server);

    const healthRes = await fetch(`${started.url}/health`);
    expect(healthRes.status).toBe(200);

    // Wait for finish event to trigger log callback
    await new Promise((r) => setTimeout(r, 50));
    expect(logs.length).toBeGreaterThanOrEqual(1);
    const firstLog = logs[0] as Record<string, unknown>;
    expect(firstLog).toMatchObject({
      actorClass: "anonymous",
      method: "GET",
      routeTemplate: "/health",
      status: 200,
    });
    expect(typeof firstLog.durationMs).toBe("number");
    expect(typeof firstLog.correlationId).toBe("string");
    expect(firstLog).not.toHaveProperty("body");
    expect(firstLog).not.toHaveProperty("headers");
    expect(firstLog).not.toHaveProperty("token");
    expect(firstLog).not.toHaveProperty("targetOrigin");
  });
});

describe("configuration reload on SIGHUP", () => {
  const environment = {
    APP_ENV: "test",
    APP_NAME: "api",
    APP_PORT: "3000",
    DATABASE_URL: "postgresql://rampspec@database.example.test/rampspec",
    EVIDENCE_BUCKET: "rampspec-evidence",
    GITHUB_APP_ID: "12345",
    GITHUB_PRIVATE_KEY_REF: "vault://github/private-key",
    KMS_KEY_ID: "rampspec-test-key",
    KMS_PROVIDER: "vault",
    OBJECT_STORAGE_BUCKET: "rampspec-artifacts",
    OBJECT_STORAGE_ENDPOINT: "https://objects.example.test",
    OIDC_CLIENT_ID: "rampspec-test",
    OIDC_CLIENT_SECRET_REF: "vault://oidc/client-secret",
    OIDC_ISSUER: "https://identity.example.test",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://telemetry.example.test",
    REDIS_URL: "rediss://redis.example.test:6379",
    STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
    STELLAR_NETWORK: "testnet",
    STELLAR_NETWORK_PASSPHRASE: knownNetworkPassphrases.testnet,
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  };

  it("applies the file, survives bad input, and stops when closed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
    directories.push(directory);
    const file = join(directory, "api.env");
    const readEnvironment = () => readConfigFile(file, environment);
    await writeFile(file, "OIDC_CLIENT_ID=first\n");
    const config = new ReloadableConfig("api", await readEnvironment());
    let notify: (outcome: string) => void = () => undefined;
    const before = process.listenerCount("SIGHUP");
    const started = await startApiServer({
      configReload: {
        config,
        onResult: ({ outcome }) => notify(outcome),
        readEnvironment,
      },
      dataFile: join(directory, "runs.json"),
      port: 0,
    });
    servers.push(started.server);
    const hangup = () =>
      new Promise<string>((resolve) => {
        notify = resolve;
        process.emit("SIGHUP");
      });

    await writeFile(file, "OIDC_CLIENT_ID=second\n");
    await expect(hangup()).resolves.toBe("applied");
    expect(config.current.config.OIDC_CLIENT_ID).toBe("second");

    await writeFile(file, "OIDC_ISSUER=not-a-url\n");
    await expect(hangup()).resolves.toBe("invalid");
    await rm(file);
    await expect(hangup()).resolves.toBe("source_unavailable");
    expect(config.current.config.OIDC_CLIENT_ID).toBe("second");
    expect((await fetch(`${started.url}/health`)).status).toBe(200);

    await new Promise<void>((resolve) => started.server.close(() => resolve()));
    expect(process.listenerCount("SIGHUP")).toBe(before);
  });
});
