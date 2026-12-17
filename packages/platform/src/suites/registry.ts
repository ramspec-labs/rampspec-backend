import { createHash } from "node:crypto";
import { createId, type OpaqueId } from "../../../domain/src/index.js";
import { DomainError } from "../../../domain/src/index.js";
import { type AuditActorType, AuditService } from "../audit/service.js";

// ─── Suite status & interface ────────────────────────────────────────────────

export type SuiteStatus = "draft" | "published" | "active" | "inactive" | "archived";

export interface Suite {
  readonly id: OpaqueId<"suite">;
  readonly name: string;
  readonly version: string;
  readonly lockHash: string;
  readonly scenarios: Readonly<Record<string, string>>;
  readonly rulePacks: Readonly<Record<string, string>>;
  readonly status: SuiteStatus;
  readonly activatedAt?: string;
  readonly activatedBy?: string;
  readonly previousVersionId?: OpaqueId<"suite">;
}

// ─── Repository ──────────────────────────────────────────────────────────────

export interface SuiteRepository {
  insert(suite: Suite): Promise<void>;
  get(id: OpaqueId<"suite">): Promise<Suite | undefined>;
  update(suite: Suite): Promise<void>;
  findActive(suiteFamily: string): Promise<Suite | undefined>;
  listHistory(suiteFamily: string): Promise<readonly Suite[]>;
}

// ─── Activation actor & policy ───────────────────────────────────────────────

export interface ActivationActor {
  readonly id: string;
  readonly type: AuditActorType;
  readonly organizationId: string;
  readonly requestId: string;
  readonly traceId?: string;
}

export interface SuiteActivationPolicy {
  assertCanActivate(actor: ActivationActor, suiteOrganizationId: string): void;
}

// ─── Domain errors ───────────────────────────────────────────────────────────

export class SuiteNotFoundError extends DomainError {
  constructor(id: string) {
    super({ code: "suite-not-found", detail: `Suite ${id} not found.`, status: 404, title: "Suite Not Found" });
  }
}

export class SuiteNotPublishedError extends DomainError {
  constructor(id: string, currentStatus: string) {
    super({ code: "invalid-status", detail: `Suite ${id} has status "${currentStatus}" and cannot be activated.`, status: 400, title: "Suite Not Activatable" });
  }
}

export class NoRollbackTargetError extends DomainError {
  constructor(suiteFamily: string) {
    super({ code: "no-rollback-target", detail: `No rollback target found for suite family "${suiteFamily}".`, status: 400, title: "No Rollback Target" });
  }
}

export class UnauthorizedError extends DomainError {
  constructor(detail = "Not authorized to perform this action.") {
    super({ code: "access-denied", detail, status: 403, title: "Unauthorized" });
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function hash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value, Object.keys(value as object).sort()), "utf8")
    .digest("hex");
}

const permissivePolicy: SuiteActivationPolicy = { assertCanActivate: () => undefined };

// ─── Registry ────────────────────────────────────────────────────────────────

export class SuiteRegistry {
  private readonly repository: SuiteRepository;
  private readonly audit: AuditService | undefined;
  private readonly policy: SuiteActivationPolicy;
  private readonly clock: () => Date;

  constructor(options: {
    readonly repository: SuiteRepository;
    readonly audit?: AuditService;
    readonly policy?: SuiteActivationPolicy;
    readonly clock?: () => Date;
  }) {
    this.repository = options.repository;
    this.audit = options.audit;
    this.policy = options.policy ?? permissivePolicy;
    this.clock = options.clock ?? (() => new Date());
  }

  async register(input: {
    readonly name: string;
    readonly version: string;
    readonly scenarios: Readonly<Record<string, string>>;
    readonly rulePacks: Readonly<Record<string, string>>;
  }): Promise<Suite> {
    if (!input.name.trim() || !/^\d+\.\d+\.\d+$/u.test(input.version))
      throw new Error("Invalid suite identity.");
    if (!Object.keys(input.scenarios).length || !Object.keys(input.rulePacks).length)
      throw new Error("Suite lock must contain scenarios and rule packs.");
    const lockHash = hash({ rulePacks: input.rulePacks, scenarios: input.scenarios });
    const suite: Suite = Object.freeze({
      id: createId("suite"),
      lockHash,
      name: input.name.trim(),
      rulePacks: Object.freeze({ ...input.rulePacks }),
      scenarios: Object.freeze({ ...input.scenarios }),
      status: "draft" as const,
      version: input.version,
    });
    await this.repository.insert(suite);
    return suite;
  }

  async publish(id: string): Promise<Suite> {
    const suite = await this.repository.get(id as OpaqueId<"suite">);
    if (!suite) throw new Error("Suite not found.");
    return this.repository
      .update(Object.freeze({ ...suite, status: "published" as const }))
      .then(() => ({ ...suite, status: "published" as const }));
  }

  async activate(id: string, actor: ActivationActor): Promise<Suite> {
    // 1. Load
    const suite = await this.repository.get(id as OpaqueId<"suite">);
    if (!suite) throw new SuiteNotFoundError(id);

    // 2. Authorize
    this.policy.assertCanActivate(actor, actor.organizationId);

    // 3. Idempotent — already active
    if (suite.status === "active") return suite;

    // 4. Must be published or inactive to activate
    if (suite.status !== "published" && suite.status !== "inactive") {
      throw new SuiteNotPublishedError(id, suite.status);
    }

    // 5. Deactivate the current active version for this family (if any)
    const existing = await this.repository.findActive(suite.name);
    if (existing) {
      await this.repository.update(Object.freeze({ ...existing, status: "inactive" as const }));
    }

    // 6. Build activated suite
    const activated: Suite = Object.freeze({
      ...suite,
      status: "active" as const,
      activatedAt: this.clock().toISOString(),
      activatedBy: actor.id,
      previousVersionId: existing?.id,
    });

    // 7. Persist
    await this.repository.update(activated);

    // 8. Audit
    if (this.audit) {
      await this.audit.record({
        action: "suite.version.activated",
        actorId: actor.id,
        actorType: actor.type,
        organizationId: actor.organizationId,
        requestId: actor.requestId,
        targetId: activated.id,
        targetType: "suite",
        traceId: actor.traceId,
        metadata: {
          suite_name: suite.name,
          new_version: suite.version,
          new_version_id: activated.id,
          previous_version_id: existing?.id ?? null,
        },
      });
    }

    return activated;
  }

  async rollback(suiteFamily: string, actor: ActivationActor): Promise<Suite> {
    // 1. Find current active
    const currentActive = await this.repository.findActive(suiteFamily);
    if (!currentActive) throw new NoRollbackTargetError(suiteFamily);

    // 2. Authorize
    this.policy.assertCanActivate(actor, actor.organizationId);

    // 3. Must have a previous version to roll back to
    if (!currentActive.previousVersionId) throw new NoRollbackTargetError(suiteFamily);

    // 4. Load previous
    const target = await this.repository.get(currentActive.previousVersionId);
    if (!target) throw new SuiteNotFoundError(currentActive.previousVersionId);

    // 5. Cannot restore archived
    if (target.status === "archived") throw new SuiteNotPublishedError(target.id, "archived");

    // 6. Deactivate current
    await this.repository.update(Object.freeze({ ...currentActive, status: "inactive" as const }));

    // 7. Build restored suite
    const restored: Suite = Object.freeze({
      ...target,
      status: "active" as const,
      activatedAt: this.clock().toISOString(),
      activatedBy: actor.id,
    });

    // 8. Persist
    await this.repository.update(restored);

    // 9. Audit — note: "suite.version.rolled-back" uses hyphen to satisfy action regex ^[a-z][a-z0-9.:-]+$
    if (this.audit) {
      await this.audit.record({
        action: "suite.version.rolled-back",
        actorId: actor.id,
        actorType: actor.type,
        organizationId: actor.organizationId,
        requestId: actor.requestId,
        targetId: restored.id,
        targetType: "suite",
        traceId: actor.traceId,
        metadata: {
          suite_name: suiteFamily,
          restored_version: target.version,
          restored_version_id: target.id,
          prior_active_version_id: currentActive.id,
        },
      });
    }

    return restored;
  }
}

// ─── In-memory repository ────────────────────────────────────────────────────

export class InMemorySuiteRepository implements SuiteRepository {
  private readonly suites = new Map<string, Suite>();

  insert(suite: Suite): Promise<void> {
    this.suites.set(suite.id, suite);
    return Promise.resolve();
  }

  get(id: OpaqueId<"suite">): Promise<Suite | undefined> {
    return Promise.resolve(this.suites.get(id));
  }

  update(suite: Suite): Promise<void> {
    this.suites.set(suite.id, suite);
    return Promise.resolve();
  }

  findActive(suiteFamily: string): Promise<Suite | undefined> {
    for (const suite of this.suites.values()) {
      if (suite.status === "active" && suite.name === suiteFamily) return Promise.resolve(suite);
    }
    return Promise.resolve(undefined);
  }

  listHistory(suiteFamily: string): Promise<readonly Suite[]> {
    const all = [...this.suites.values()].filter((s) => s.name === suiteFamily);
    all.sort((a, b) => {
      if (a.activatedAt && b.activatedAt) return b.activatedAt.localeCompare(a.activatedAt);
      if (a.activatedAt) return -1;
      if (b.activatedAt) return 1;
      return 0;
    });
    return Promise.resolve(all);
  }
}
