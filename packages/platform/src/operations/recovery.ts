import { createHash } from "node:crypto";

import type { AuditService } from "../audit/service.js";
import type { Role } from "../auth/authorization.js";
import { defaultMetrics, type Metrics } from "../observability/metrics.js";
import { assertIsolatedRestoreTarget } from "./backup.js";

export type BackupManifest = { createdAt: string; objectKeys: string[]; checksum: string; rpoMinutes: number; rtoHours: number };
export function createRecoveryManifest(objectKeys: string[], now = new Date()): BackupManifest { const keys = [...objectKeys].sort(); return { createdAt: now.toISOString(), objectKeys: keys, checksum: createHash("sha256").update(keys.join("\n")).digest("hex"), rpoMinutes: 15, rtoHours: 4 }; }

/** Limits applied to every point-in-time restore rehearsal. */
export const restoreRehearsalLimits = {
  defaultTimeoutMs: 4 * 60 * 60 * 1000,
  maxCandidates: 1000,
  maxCheckpointTables: 200,
  maxTimeoutMs: 24 * 60 * 60 * 1000,
} as const;

export interface BaseBackup {
  /** The backup can restore any instant from here to the end of the WAL. */
  readonly completedAt: string;
  readonly id: string;
}

/** Expected database contents at the selected timestamp. */
export interface RestoreCheckpoint {
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly schemaVersion: number;
}

/**
 * Connects the rehearsal to the database platform. Implementations must stop
 * work when `signal` aborts, and `destroy` must succeed when the target was
 * only partly created or does not exist.
 */
export interface PointInTimeRestoreDriver {
  destroy(target: string): Promise<void>;
  inspect(target: string, signal: AbortSignal): Promise<RestoreCheckpoint>;
  restore(input: {
    readonly backupId: string;
    readonly recoverTo: string;
    readonly signal: AbortSignal;
    readonly target: string;
  }): Promise<void>;
}

export type RestoreRehearsalFailure =
  | "checkpoint_mismatch"
  | "cleanup_failed"
  | "inspect_failed"
  | "restore_failed"
  | "timed_out";

export interface RestoreRehearsalReport {
  readonly backupId: string;
  readonly durationMs: number;
  readonly failures: readonly RestoreRehearsalFailure[];
  /** Checkpoint fields that differ, by name only. */
  readonly mismatches: readonly string[];
  readonly recoverTo: string;
  /** Stable for the same backup, timestamp, target, and checkpoint. */
  readonly rehearsalId: string;
  readonly status: "failed" | "passed";
  readonly target: string;
}

export interface RestoreRehearsalRequest {
  readonly actorId: string;
  readonly backups: readonly BaseBackup[];
  readonly checkpoint: RestoreCheckpoint;
  readonly organizationId: string;
  readonly recoverTo: string;
  readonly requestId: string;
  readonly role: Role;
  readonly target: string;
  /** Bounds restore and inspection together, and cleanup separately. */
  readonly timeoutMs?: number;
  /** Latest instant covered by archived WAL. */
  readonly walArchivedThrough: string;
}

function parseInstant(value: string, name: string): number {
  const time = Date.parse(value);
  if (!/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || Number.isNaN(time)) {
    throw new Error(`${name} must be an ISO 8601 timestamp with a time zone.`);
  }
  return time;
}

/**
 * Choose the newest base backup completed at or before `recoverTo`. Both ends
 * of the recoverable window are inclusive.
 */
export function selectBaseBackup(
  backups: readonly BaseBackup[],
  recoverTo: string,
  walArchivedThrough: string,
): BaseBackup {
  if (backups.length > restoreRehearsalLimits.maxCandidates) {
    throw new Error("Too many base backups to select from.");
  }
  const target = parseInstant(recoverTo, "recoverTo");
  if (target > parseInstant(walArchivedThrough, "walArchivedThrough")) {
    throw new Error("The selected timestamp is after the last archived WAL.");
  }
  const [selected] = backups
    .map((backup) => ({
      backup,
      completedAt: parseInstant(backup.completedAt, "Backup completedAt"),
    }))
    .filter(({ completedAt }) => completedAt <= target)
    .sort(
      (left, right) =>
        right.completedAt - left.completedAt ||
        (left.backup.id < right.backup.id ? -1 : 1),
    );
  if (!selected) {
    throw new Error("No base backup covers the selected timestamp.");
  }
  return selected.backup;
}

async function withDeadline<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new RehearsalTimeoutError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

class RehearsalTimeoutError extends Error {}

function sortedRowCounts(
  checkpoint: RestoreCheckpoint,
): readonly (readonly [string, number])[] {
  return Object.entries(checkpoint.rowCounts).sort(([left], [right]) =>
    left < right ? -1 : 1,
  );
}

function assertValidCheckpoint(checkpoint: RestoreCheckpoint): void {
  const rowCounts = Object.entries(checkpoint.rowCounts);
  if (
    !Number.isSafeInteger(checkpoint.schemaVersion) ||
    checkpoint.schemaVersion < 1 ||
    rowCounts.length === 0 ||
    rowCounts.length > restoreRehearsalLimits.maxCheckpointTables ||
    rowCounts.some(
      ([table, count]) =>
        !/^[a-z_][a-z0-9_.]{0,127}$/u.test(table) ||
        !Number.isSafeInteger(count) ||
        count < 0,
    )
  ) {
    throw new Error("Invalid restore validation checkpoint.");
  }
}

function compareCheckpoint(
  expected: RestoreCheckpoint,
  actual: RestoreCheckpoint,
): readonly string[] {
  const mismatches = sortedRowCounts(expected)
    .filter(([table, count]) => actual.rowCounts[table] !== count)
    .map(([table]) => `rowCounts.${table}`);
  return actual.schemaVersion === expected.schemaVersion
    ? mismatches
    : ["schemaVersion", ...mismatches];
}

/**
 * Rehearses a point-in-time restore into an isolated target, compares the
 * result with a validation checkpoint, and always removes the target.
 *
 * Invalid requests throw before the driver is called. Once the restore has
 * started, every problem is returned as a failed report and audited.
 */
export class PointInTimeRestoreRehearsal {
  private readonly activeTargets = new Set<string>();
  private readonly clock: () => Date;
  private readonly metrics: Metrics;

  public constructor(
    private readonly options: {
      readonly auditService: AuditService;
      readonly clock?: () => Date;
      readonly driver: PointInTimeRestoreDriver;
      readonly metrics?: Metrics;
    },
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.metrics = options.metrics ?? defaultMetrics;
  }

  public async run(
    request: RestoreRehearsalRequest,
  ): Promise<RestoreRehearsalReport> {
    if (!["admin", "owner"].includes(request.role)) {
      throw new Error("Unauthorized: role cannot rehearse database restores.");
    }
    if (!/^[a-z][a-z0-9_-]{2,62}$/u.test(request.target)) {
      throw new Error("Invalid restore rehearsal target.");
    }
    assertIsolatedRestoreTarget(request.target);
    const timeoutMs =
      request.timeoutMs ?? restoreRehearsalLimits.defaultTimeoutMs;
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > restoreRehearsalLimits.maxTimeoutMs
    ) {
      throw new Error("Restore rehearsal timeout is out of bounds.");
    }
    assertValidCheckpoint(request.checkpoint);
    const startedAt = this.clock().getTime();
    if (parseInstant(request.recoverTo, "recoverTo") > startedAt) {
      throw new Error("The selected timestamp is in the future.");
    }
    const backup = selectBaseBackup(
      request.backups,
      request.recoverTo,
      request.walArchivedThrough,
    );
    if (this.activeTargets.has(request.target)) {
      throw new Error("A rehearsal is already running for this target.");
    }

    this.activeTargets.add(request.target);
    try {
      const { failures, mismatches } = await this.exercise(
        request,
        backup.id,
        timeoutMs,
      );
      const recoverTo = new Date(request.recoverTo).toISOString();
      const report: RestoreRehearsalReport = Object.freeze({
        backupId: backup.id,
        durationMs: Math.max(0, this.clock().getTime() - startedAt),
        failures: Object.freeze(failures),
        mismatches: Object.freeze(mismatches),
        recoverTo,
        rehearsalId: createHash("sha256")
          .update(
            JSON.stringify([
              backup.id,
              recoverTo,
              request.target,
              request.checkpoint.schemaVersion,
              sortedRowCounts(request.checkpoint),
            ]),
            "utf8",
          )
          .digest("hex"),
        status: failures.length === 0 ? "passed" : "failed",
        target: request.target,
      });
      this.metrics.increment("restore_rehearsals_total", {
        status: report.status,
      });
      await this.options.auditService.record({
        action: "recovery.rehearsal",
        actorId: request.actorId,
        actorType: "user",
        metadata: {
          backupId: report.backupId,
          failures: report.failures.join(","),
          recoverTo: report.recoverTo,
          status: report.status,
          target: report.target,
        },
        now: this.clock(),
        organizationId: request.organizationId,
        requestId: request.requestId,
        targetId: report.rehearsalId,
        targetType: "restore_rehearsal",
      });
      return report;
    } finally {
      this.activeTargets.delete(request.target);
    }
  }

  private async exercise(
    request: RestoreRehearsalRequest,
    backupId: string,
    timeoutMs: number,
  ): Promise<{
    readonly failures: RestoreRehearsalFailure[];
    readonly mismatches: readonly string[];
  }> {
    const { driver } = this.options;
    const { target } = request;
    const failures: RestoreRehearsalFailure[] = [];
    let mismatches: readonly string[] = [];
    let phase: RestoreRehearsalFailure = "restore_failed";
    const recoverTo = new Date(request.recoverTo).toISOString();

    try {
      const actual = await withDeadline(timeoutMs, async (signal) => {
        await driver.restore({ backupId, recoverTo, signal, target });
        signal.throwIfAborted();
        phase = "inspect_failed";
        return driver.inspect(target, signal);
      });
      mismatches = compareCheckpoint(request.checkpoint, actual);
      if (mismatches.length > 0) failures.push("checkpoint_mismatch");
    } catch (error) {
      // Driver errors can contain connection strings, so report the phase only.
      failures.push(error instanceof RehearsalTimeoutError ? "timed_out" : phase);
    }

    try {
      await withDeadline(timeoutMs, () => driver.destroy(target));
    } catch {
      failures.push("cleanup_failed");
    }
    return { failures, mismatches };
  }
}
