import type { OpaqueId } from "../../../domain/src/index.js";
import type { RampSpecSuiteLock } from "../../../generated/schemas/index.js";

/**
 * Service for resolving suite locks and retrieving their complete specifications.
 * Suite locks are immutable compositions of scenarios and rule packs at specific versions.
 */
export interface SuiteLockService {
  /**
   * Resolve a suite lock by its hash.
   * Returns the complete lock document containing all scenario and rule pack versions.
   * Returns undefined if the lock is not found or if the organization lacks access.
   * Tenant isolation is enforced by row-level security at the database layer.
   *
   * @param organizationId - The organization requesting the lock (enforced by RLS)
   * @param lockHash - The 64-character hex SHA256 hash of the lock
   * @returns The lock document, or undefined if not found or inaccessible
   */
  resolveLock(
    organizationId: OpaqueId<"organization">,
    lockHash: string,
  ): Promise<RampSpecSuiteLock | undefined>;
}

/**
 * Row type for database query result.
 * Reflects the structure of rampspec.suite_versions table's lock_document column.
 */
interface SuiteLockRow {
  readonly lock_document: RampSpecSuiteLock;
}

/**
 * PostgreSQL-based implementation of SuiteLockService.
 * Queries the suite_versions table with tenant isolation via RLS.
 */
export class PostgresSuiteLockService implements SuiteLockService {
  constructor(
    private readonly query: <Row extends Record<string, unknown>>(
      sql: string,
      params: readonly unknown[],
    ) => Promise<{ readonly rows: readonly Row[] }>,
  ) {}

  async resolveLock(
    organizationId: OpaqueId<"organization">,
    lockHash: string,
  ): Promise<RampSpecSuiteLock | undefined> {
    const result = await this.query<SuiteLockRow>(
      `SELECT lock_document
       FROM rampspec.suite_versions
       WHERE organization_id = $1 AND lock_hash = $2`,
      [organizationId, lockHash],
    );

    return result.rows[0]?.lock_document;
  }
}

/**
 * In-memory implementation for testing.
 */
export class InMemorySuiteLockService implements SuiteLockService {
  private readonly locks = new Map<string, Map<string, RampSpecSuiteLock>>();

  /**
   * Store a lock for an organization. Used for testing.
   */
  public insertLock(
    organizationId: OpaqueId<"organization">,
    lock: RampSpecSuiteLock,
  ): void {
    if (!this.locks.has(organizationId)) {
      this.locks.set(organizationId, new Map());
    }
    const orgLocks = this.locks.get(organizationId)!;
    orgLocks.set(lock.lockHash, lock);
  }

  async resolveLock(
    organizationId: OpaqueId<"organization">,
    lockHash: string,
  ): Promise<RampSpecSuiteLock | undefined> {
    return this.locks.get(organizationId)?.get(lockHash);
  }
}
