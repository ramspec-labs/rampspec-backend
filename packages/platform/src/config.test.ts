import { describe, expect, it } from "vitest";

import {
  applicationNames,
  getConfigurationProvenance,
  knownNetworkPassphrases,
  loadConfig,
  ReloadableConfig,
  restartRequiredConfigKeys,
} from "./config.js";
import { Metrics } from "./observability/metrics.js";

function validEnvironment(
  application: (typeof applicationNames)[number],
): NodeJS.ProcessEnv {
  return {
    APP_ENV: "test",
    APP_NAME: application,
    APP_PORT: "3000",
    CONTROL_PLANE_URL: "https://control.example.test",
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
    RUNNER_CONTROL_PLANE_URL: "https://control.example.test",
    RUNNER_MODE: "local",
    STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
    STELLAR_NETWORK: "testnet",
    STELLAR_NETWORK_PASSPHRASE: knownNetworkPassphrases.testnet,
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    TEMPORAL_ADDRESS: "temporal.example.test:7233",
    TEMPORAL_NAMESPACE: "rampspec-test",
    WEBHOOK_SIGNING_SECRET_REF: "vault://webhooks/signing-secret",
  };
}

describe("application configuration", () => {
  it.each(applicationNames)("loads the %s profile", (application) => {
    const config = loadConfig(application, validEnvironment(application));
    expect(config.APP_NAME).toBe(application);
  });

  const representativeRequiredKey = {
    api: "GITHUB_APP_ID",
    browser: "RUNNER_MODE",
    cli: "CONTROL_PLANE_URL",
    evidence: "EVIDENCE_BUCKET",
    gateway: "OIDC_ISSUER",
    report: "OBJECT_STORAGE_BUCKET",
    scheduler: "REDIS_URL",
    webhook: "WEBHOOK_SIGNING_SECRET_REF",
    workflow: "TEMPORAL_NAMESPACE",
  } as const;

  it.each(applicationNames)(
    "reports missing %s configuration",
    (application) => {
      const environment = validEnvironment(application);
      const key = representativeRequiredKey[application];
      delete environment[key];
      expect(() => loadConfig(application, environment)).toThrow(key);
    },
  );

  it("rejects an app-name conflict", () => {
    const environment = validEnvironment("api");
    environment.APP_NAME = "cli";
    expect(() => loadConfig("api", environment)).toThrow("does not match api");
  });

  it("rejects a passphrase for the wrong network", () => {
    const environment = validEnvironment("workflow");
    environment.STELLAR_NETWORK = "pubnet";
    expect(() => loadConfig("workflow", environment)).toThrow(
      "does not match pubnet",
    );
  });

  it("allows an explicitly named custom network only with an unknown passphrase", () => {
    const environment = validEnvironment("workflow");
    environment.STELLAR_NETWORK = "custom";
    environment.STELLAR_NETWORK_PASSPHRASE = "RampSpec Isolated Network ; 2026";
    environment.STELLAR_CUSTOM_NETWORK_ID = "rampspec-isolated";
    expect(loadConfig("workflow", environment).STELLAR_NETWORK).toBe("custom");
  });

  it("rejects raw secret values and unknown managed keys", () => {
    expect(() =>
      loadConfig("api", {
        ...validEnvironment("api"),
        OIDC_CLIENT_SECRET: "secret",
      }),
    ).toThrow("secret reference");
    expect(() =>
      loadConfig("api", {
        ...validEnvironment("api"),
        STELLAR_NETWROK: "testnet",
      }),
    ).toThrow("Unknown RampSpec configuration key");
  });

  it("requires HTTPS and external key management in production", () => {
    const environment = validEnvironment("api");
    environment.APP_ENV = "production";
    environment.KMS_PROVIDER = "local";
    expect(() => loadConfig("api", environment)).toThrow("local KMS");

    environment.KMS_PROVIDER = "vault";
    environment.OBJECT_STORAGE_ENDPOINT = "http://objects.example.test";
    expect(() => loadConfig("api", environment)).toThrow("must use HTTPS");
  });

  it("exposes configuration provenance while redacting secrets and private endpoints", () => {
    const env = validEnvironment("api");
    const provenance = getConfigurationProvenance("api", env);

    // Provenance tracks key and source
    expect(provenance.APP_NAME).toEqual({
      isSecret: false,
      key: "APP_NAME",
      source: "environment",
      value: "api",
    });
    expect(provenance.APP_ENV).toEqual({
      isSecret: false,
      key: "APP_ENV",
      source: "environment",
      value: "test",
    });

    // Secret and private endpoint values are redacted/omitted
    expect(provenance.DATABASE_URL?.isSecret).toBe(true);
    expect(provenance.DATABASE_URL?.value).toBeUndefined();

    expect(provenance.GITHUB_PRIVATE_KEY_REF?.isSecret).toBe(true);
    expect(provenance.GITHUB_PRIVATE_KEY_REF?.value).toBeUndefined();

    expect(provenance.OIDC_CLIENT_SECRET_REF?.isSecret).toBe(true);
    expect(provenance.OIDC_CLIENT_SECRET_REF?.value).toBeUndefined();

    expect(provenance.CONTROL_PLANE_URL?.isSecret).toBe(true);
    expect(provenance.CONTROL_PLANE_URL?.value).toBeUndefined();

    const serialized = JSON.stringify(provenance);
    expect(serialized).not.toContain("vault://github/private-key");
    expect(serialized).not.toContain("vault://oidc/client-secret");
    expect(serialized).not.toContain("database.example.test");
  });
});

describe("configuration hot reload", () => {
  const base = validEnvironment("api");
  const next = { ...base, REDIS_URL: "rediss://redis-2.example.test:6379" };

  it("applies a valid change atomically", async () => {
    const metrics = new Metrics();
    const seen: (string | undefined)[] = [];
    const config = new ReloadableConfig("api", base, {
      appliers: [
        (candidate) => {
          seen.push(candidate.REDIS_URL);
          expect(config.current.revision).toBe(1);
        },
      ],
      metrics,
    });
    const before = config.current;

    await expect(config.reload(next)).resolves.toEqual({
      changedKeys: ["REDIS_URL"],
      outcome: "applied",
      revision: 2,
    });
    expect(seen).toEqual([next.REDIS_URL]);
    expect(config.current.config.REDIS_URL).toBe(next.REDIS_URL);
    expect(before.config.REDIS_URL).toBe(base.REDIS_URL);
    expect(metrics.toPrometheusText()).toContain("outcome=applied");
  });

  it("treats a repeated reload as unchanged without calling appliers", async () => {
    let calls = 0;
    const config = new ReloadableConfig("api", base, {
      appliers: [() => void (calls += 1)],
    });
    await config.reload(next);
    await expect(config.reload(next)).resolves.toEqual({
      changedKeys: [],
      outcome: "unchanged",
      revision: 2,
    });
    expect(calls).toBe(1);
  });

  it("keeps the active snapshot when validation fails, without quoting values", async () => {
    const config = new ReloadableConfig("api", base);
    const before = config.current;
    for (const invalid of [
      { ...next, OIDC_CLIENT_SECRET: "raw-secret-value" },
      { ...next, REDIS_URL: "http://user:pass@redis.example.test" },
      { ...next, STELLAR_NETWORK: "pubnet" },
      {},
    ]) {
      const result = await config.reload(invalid);
      expect(result).toEqual({
        changedKeys: [],
        outcome: "invalid",
        revision: 1,
      });
    }
    expect(config.current).toBe(before);
  });

  it("requires a restart for network, identity, and storage keys", () => {
    expect(restartRequiredConfigKeys).toEqual(
      expect.arrayContaining(["APP_ENV", "DATABASE_URL", "STELLAR_NETWORK"]),
    );
  });

  it("refuses the whole reload when any restart-only key changes", async () => {
    const config = new ReloadableConfig("api", base);
    await expect(
      config.reload({
        ...next,
        DATABASE_URL: "postgresql://rampspec@other.example.test/rampspec",
      }),
    ).resolves.toEqual({
      changedKeys: ["DATABASE_URL"],
      outcome: "restart_required",
      revision: 1,
    });
    expect(config.current.config.REDIS_URL).toBe(base.REDIS_URL);
  });

  it("rolls back applied components in reverse when a later one fails", async () => {
    const calls: string[] = [];
    const record =
      (name: string, failFor?: string) =>
      (candidate: { readonly REDIS_URL?: string | undefined }) => {
        const value = candidate.REDIS_URL === next.REDIS_URL ? "new" : "old";
        calls.push(`${name}:${value}`);
        if (value === failFor) throw new Error("rediss://secret");
      };
    const config = new ReloadableConfig("api", base, {
      appliers: [record("a"), record("b", "new"), record("c")],
    });
    await expect(config.reload(next)).resolves.toEqual({
      changedKeys: ["REDIS_URL"],
      outcome: "apply_failed",
      revision: 1,
    });
    expect(calls).toEqual(["a:new", "b:new", "b:old", "a:old"]);
    expect(config.current.config.REDIS_URL).toBe(base.REDIS_URL);
  });

  it("reports a failed rollback and still restores the other components", async () => {
    const restored: string[] = [];
    const config = new ReloadableConfig("api", base, {
      appliers: [
        (candidate) => void restored.push(String(candidate.REDIS_URL)),
        () => Promise.reject(new Error("unavailable")),
      ],
    });
    await expect(config.reload(next)).resolves.toMatchObject({
      outcome: "rollback_failed",
      revision: 1,
    });
    expect(restored).toEqual([next.REDIS_URL, base.REDIS_URL]);
  });

  it("serializes reloads and rejects a stale expected revision", async () => {
    const config = new ReloadableConfig("api", base);
    const { revision } = config.current;
    const results = await Promise.all([
      config.reload(next, { expectedRevision: revision }),
      config.reload(
        { ...base, OIDC_CLIENT_ID: "other" },
        { expectedRevision: revision },
      ),
    ]);
    expect(results.map(({ outcome }) => outcome)).toEqual([
      "applied",
      "stale_revision",
    ]);
    expect(config.current.config.REDIS_URL).toBe(next.REDIS_URL);
  });

  it("ignores changes made to the environment after the call", async () => {
    const config = new ReloadableConfig("api", base);
    const candidate = { ...next };
    const pending = config.reload(candidate);
    candidate.REDIS_URL = "invalid";
    await expect(pending).resolves.toMatchObject({ outcome: "applied" });
  });
});
