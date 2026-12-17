import { describe, expect, it } from "vitest";
import {
  InMemorySuiteRepository,
  SuiteRegistry,
  SuiteNotFoundError,
  SuiteNotPublishedError,
  NoRollbackTargetError,
  UnauthorizedError,
  type ActivationActor,
  type SuiteActivationPolicy,
} from "./registry.js";
import { AuditService, InMemoryAuditStore } from "../audit/service.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fixedNow = new Date("2024-06-01T12:00:00.000Z");

function makeActor(overrides?: Partial<ActivationActor>): ActivationActor {
  return {
    id: "user_test",
    type: "user",
    organizationId: "org_test",
    requestId: "req_test",
    ...overrides,
  };
}

function makeRegistry(policyOverride?: SuiteActivationPolicy) {
  const repository = new InMemorySuiteRepository();
  const auditStore = new InMemoryAuditStore();
  const audit = new AuditService(auditStore);
  const policy: SuiteActivationPolicy = policyOverride ?? { assertCanActivate: () => undefined };
  const registry = new SuiteRegistry({ repository, audit, policy, clock: () => fixedNow });
  return { registry, repository, auditStore, audit };
}

async function registerAndPublish(
  registry: SuiteRegistry,
  overrides?: { name?: string; version?: string }
) {
  const suite = await registry.register({
    name: overrides?.name ?? "Core",
    version: overrides?.version ?? "1.0.0",
    scenarios: { "scenario.discovery": "1.0.0" },
    rulePacks: { core: "1.0.0" },
  });
  await registry.publish(suite.id);
  return suite;
}

// ─── Original tests (unchanged) ──────────────────────────────────────────────

describe("suite registry", () => {
  it("creates a lock hash and publishes an immutable suite", async () => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    const suite = await registry.register({
      name: "Core",
      version: "1.0.0",
      scenarios: { "scenario.discovery": "1.0.0" },
      rulePacks: { core: "1.0.0" },
    });
    expect(suite.lockHash).toHaveLength(64);
    expect((await registry.publish(suite.id)).status).toBe("published");
  });

  it("rejects incomplete locks", async () => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    await expect(
      registry.register({ name: "Core", version: "1.0.0", scenarios: {}, rulePacks: {} })
    ).rejects.toThrow("lock");
  });
});

// ─── Bug condition exploration (task 1) ──────────────────────────────────────
// These tests confirm the activation capability is NOW present after implementation.
// Before implementation they would fail with "registry.activate is not a function".

describe("bug condition — missing activation capability", () => {
  it("registry.activate() exists and returns a suite with status 'active' and a valid activatedAt", async () => {
    const { registry } = makeRegistry();
    const suite = await registerAndPublish(registry);
    const actor = makeActor();

    const result = await registry.activate(suite.id, actor);

    expect(result.status).toBe("active");
    expect(typeof result.activatedAt).toBe("string");
    expect(result.activatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u);
  });

  it("repository.findActive() exists and returns the active suite", async () => {
    const { registry, repository } = makeRegistry();
    const suite = await registerAndPublish(registry);
    const actor = makeActor();
    await registry.activate(suite.id, actor);

    const active = await repository.findActive("Core");

    expect(active).toBeDefined();
    expect(active!.status).toBe("active");
  });
});

// ─── Preservation tests (task 2) ─────────────────────────────────────────────
// These MUST PASS on both unfixed and fixed code.

const validInputs = [
  { name: "Core", version: "1.0.0", scenarios: { "s.discovery": "1.0.0" }, rulePacks: { core: "1.0.0" } },
  { name: "Extended", version: "2.1.3", scenarios: { "s.auth": "2.0.0", "s.api": "1.5.0" }, rulePacks: { security: "1.0.0" } },
  { name: "Minimal", version: "0.1.0", scenarios: { "s.basic": "0.1.0" }, rulePacks: { base: "0.1.0" } },
];

describe("preservation — register and publish unchanged", () => {
  it.each(validInputs)("register($name) returns draft with no activation fields", async (input) => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    const suite = await registry.register(input);

    expect(suite.status).toBe("draft");
    expect(suite.lockHash).toHaveLength(64);
    expect(suite.activatedAt).toBeUndefined();
    expect(suite.activatedBy).toBeUndefined();
    expect(suite.previousVersionId).toBeUndefined();
  });

  it.each(validInputs)("publish after register($name) returns published with no activation fields", async (input) => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    const suite = await registry.register(input);
    const published = await registry.publish(suite.id);

    expect(published.status).toBe("published");
    expect(published.activatedAt).toBeUndefined();
    expect(published.activatedBy).toBeUndefined();
    expect(published.previousVersionId).toBeUndefined();
  });

  it("register() with empty scenarios throws containing 'lock'", async () => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    await expect(
      registry.register({ name: "Core", version: "1.0.0", scenarios: {}, rulePacks: { core: "1.0.0" } })
    ).rejects.toThrow("lock");
  });

  it("register() with empty rulePacks throws containing 'lock'", async () => {
    const registry = new SuiteRegistry({ repository: new InMemorySuiteRepository() });
    await expect(
      registry.register({ name: "Core", version: "1.0.0", scenarios: { "s.discovery": "1.0.0" }, rulePacks: {} })
    ).rejects.toThrow("lock");
  });
});

// ─── Activation tests (task 8.1) ─────────────────────────────────────────────

describe("SuiteRegistry.activate()", () => {
  it("happy path: returns active suite with activatedAt, activatedBy, no previousVersionId", async () => {
    const { registry } = makeRegistry();
    const suite = await registerAndPublish(registry);
    const actor = makeActor();

    const result = await registry.activate(suite.id, actor);

    expect(result.status).toBe("active");
    expect(result.activatedAt).toBe(fixedNow.toISOString());
    expect(result.activatedBy).toBe(actor.id);
    expect(result.previousVersionId).toBeUndefined();
  });

  it("deactivates previous version and links via previousVersionId", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);

    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    const result = await registry.activate(v2.id, actor);

    const v1Updated = await repository.get(v1.id as any);
    expect(v1Updated!.status).toBe("inactive");
    expect(result.status).toBe("active");
    expect(result.previousVersionId).toBe(v1.id);
  });

  it("is idempotent: second activate() returns same suite with no additional audit event", async () => {
    const { registry, auditStore } = makeRegistry();
    const actor = makeActor();
    const suite = await registerAndPublish(registry);

    const first = await registry.activate(suite.id, actor);
    const second = await registry.activate(suite.id, actor);

    expect(second.id).toBe(first.id);
    expect(second.activatedAt).toBe(first.activatedAt);
    const events = await auditStore.list(actor.organizationId);
    expect(events).toHaveLength(1);
  });

  it("throws SuiteNotPublishedError for a draft suite", async () => {
    const { registry } = makeRegistry();
    const actor = makeActor();
    const suite = await registry.register({
      name: "Core", version: "1.0.0",
      scenarios: { "s.discovery": "1.0.0" }, rulePacks: { core: "1.0.0" },
    });

    await expect(registry.activate(suite.id, actor)).rejects.toBeInstanceOf(SuiteNotPublishedError);
  });

  it("throws SuiteNotPublishedError for an archived suite", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();
    const suite = await registerAndPublish(registry);
    await repository.update({ ...suite, status: "archived" });

    await expect(registry.activate(suite.id, actor)).rejects.toBeInstanceOf(SuiteNotPublishedError);
  });

  it("throws SuiteNotFoundError for a nonexistent ID", async () => {
    const { registry } = makeRegistry();
    const actor = makeActor();

    await expect(
      registry.activate("suite_00000000-0000-4000-8000-000000000000", actor)
    ).rejects.toBeInstanceOf(SuiteNotFoundError);
  });

  it("propagates UnauthorizedError from policy and records no audit event", async () => {
    const denyAll: SuiteActivationPolicy = {
      assertCanActivate: () => { throw new UnauthorizedError(); },
    };
    const { registry, auditStore } = makeRegistry(denyAll);
    const actor = makeActor();
    const suite = await registerAndPublish(registry);

    await expect(registry.activate(suite.id, actor)).rejects.toBeInstanceOf(UnauthorizedError);
    const events = await auditStore.list(actor.organizationId);
    expect(events).toHaveLength(0);
  });
});

// ─── Rollback tests (task 8.2) ────────────────────────────────────────────────

describe("SuiteRegistry.rollback()", () => {
  it("happy path: restores previous version, deactivates current", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);
    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    await registry.activate(v2.id, actor);

    const restored = await registry.rollback("Core", actor);

    expect(restored.id).toBe(v1.id);
    expect(restored.status).toBe("active");
    const v2Updated = await repository.get(v2.id as any);
    expect(v2Updated!.status).toBe("inactive");
  });

  it("throws NoRollbackTargetError when no previous version exists", async () => {
    const { registry } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);

    await expect(registry.rollback("Core", actor)).rejects.toBeInstanceOf(NoRollbackTargetError);
  });

  it("throws NoRollbackTargetError when no active version exists", async () => {
    const { registry } = makeRegistry();
    const actor = makeActor();
    await registerAndPublish(registry);

    await expect(registry.rollback("Core", actor)).rejects.toBeInstanceOf(NoRollbackTargetError);
  });

  it("throws SuiteNotPublishedError when rollback target is archived", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);
    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    await registry.activate(v2.id, actor);

    // Archive v1 (the rollback target)
    await repository.update({ ...v1, status: "archived" });

    await expect(registry.rollback("Core", actor)).rejects.toBeInstanceOf(SuiteNotPublishedError);
  });
});

// ─── Audit shape tests (task 8.3) ────────────────────────────────────────────

describe("audit events", () => {
  it("activation records correct audit event shape", async () => {
    const { registry, auditStore } = makeRegistry();
    const actor = makeActor();
    const suite = await registerAndPublish(registry);

    await registry.activate(suite.id, actor);

    const events = await auditStore.list(actor.organizationId);
    expect(events).toHaveLength(1);
    const ev = events[0]!;
    expect(ev.action).toBe("suite.version.activated");
    expect(ev.actorId).toBe(actor.id);
    expect(ev.targetType).toBe("suite");
    expect(ev.metadata["suite_name"]).toBe("Core");
    expect(ev.metadata["new_version"]).toBe("1.0.0");
    expect(ev.metadata["previous_version_id"]).toBeNull();
  });

  it("rollback records correct audit event shape", async () => {
    const { registry, auditStore } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);
    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    await registry.activate(v2.id, actor);
    await registry.rollback("Core", actor);

    const events = await auditStore.list(actor.organizationId);
    // 2 activations + 1 rollback = 3 events
    expect(events).toHaveLength(3);
    const rollbackEv = events.find((e) => e.action === "suite.version.rolled-back")!;
    expect(rollbackEv).toBeDefined();
    expect(rollbackEv.metadata["restored_version_id"]).toBe(v1.id);
    expect(rollbackEv.metadata["prior_active_version_id"]).toBe(v2.id);
  });

  it("idempotent activation produces no additional audit event", async () => {
    const { registry, auditStore } = makeRegistry();
    const actor = makeActor();
    const suite = await registerAndPublish(registry);

    await registry.activate(suite.id, actor);
    await registry.activate(suite.id, actor);

    const events = await auditStore.list(actor.organizationId);
    expect(events).toHaveLength(1);
  });

  it("rejected activation (draft) produces no audit event", async () => {
    const { registry, auditStore } = makeRegistry();
    const actor = makeActor();
    const suite = await registry.register({
      name: "Core", version: "1.0.0",
      scenarios: { "s.discovery": "1.0.0" }, rulePacks: { core: "1.0.0" },
    });

    await expect(registry.activate(suite.id, actor)).rejects.toBeInstanceOf(SuiteNotPublishedError);
    const events = await auditStore.list(actor.organizationId);
    expect(events).toHaveLength(0);
  });
});

// ─── Multi-step sequence tests (task 8.4) ─────────────────────────────────────

describe("multi-step sequence invariants", () => {
  it("only one active version after activating v1, v2, v3 in sequence", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);
    expect((await repository.findActive("Core"))!.id).toBe(v1.id);

    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    await registry.activate(v2.id, actor);
    const afterV2 = await repository.findActive("Core");
    expect(afterV2!.id).toBe(v2.id);

    const v3 = await registerAndPublish(registry, { version: "3.0.0" });
    await registry.activate(v3.id, actor);
    const afterV3 = await repository.findActive("Core");
    expect(afterV3!.id).toBe(v3.id);
  });

  it("previousVersionId chain is correct after v1→v2→v3 activations", async () => {
    const { registry } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    const a1 = await registry.activate(v1.id, actor);
    expect(a1.previousVersionId).toBeUndefined();

    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    const a2 = await registry.activate(v2.id, actor);
    expect(a2.previousVersionId).toBe(v1.id);

    const v3 = await registerAndPublish(registry, { version: "3.0.0" });
    const a3 = await registry.activate(v3.id, actor);
    expect(a3.previousVersionId).toBe(v2.id);
  });

  it("rolling back twice from v3 ends at v1 as active", async () => {
    const { registry, repository } = makeRegistry();
    const actor = makeActor();

    const v1 = await registerAndPublish(registry, { version: "1.0.0" });
    await registry.activate(v1.id, actor);
    const v2 = await registerAndPublish(registry, { version: "2.0.0" });
    await registry.activate(v2.id, actor);
    const v3 = await registerAndPublish(registry, { version: "3.0.0" });
    await registry.activate(v3.id, actor);

    // Rollback 1: v3 → v2
    const afterRollback1 = await registry.rollback("Core", actor);
    expect(afterRollback1.id).toBe(v2.id);
    expect(afterRollback1.status).toBe("active");

    // Rollback 2: v2 → v1
    const afterRollback2 = await registry.rollback("Core", actor);
    expect(afterRollback2.id).toBe(v1.id);
    expect(afterRollback2.status).toBe("active");

    const finalActive = await repository.findActive("Core");
    expect(finalActive!.id).toBe(v1.id);
    const v2Final = await repository.get(v2.id as any);
    const v3Final = await repository.get(v3.id as any);
    expect(v2Final!.status).toBe("inactive");
    expect(v3Final!.status).toBe("inactive");
  });
});
