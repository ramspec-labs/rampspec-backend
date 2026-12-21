import { describe, expect, it } from "vitest";

import { AuditService, InMemoryAuditStore } from "../audit/service.js";
import { Metrics } from "../observability/metrics.js";
import {
  createRecoveryManifest,
  PointInTimeRestoreRehearsal,
  restoreRehearsalLimits,
  selectBaseBackup,
  type PointInTimeRestoreDriver,
  type RestoreCheckpoint,
  type RestoreRehearsalRequest,
} from "./recovery.js";

it("creates deterministic recovery manifests", () => expect(createRecoveryManifest(["b", "a"]).objectKeys).toEqual(["a", "b"]));

const backups = [
  { completedAt: "2026-12-01T00:00:00Z", id: "base-1" },
  { completedAt: "2026-12-03T00:00:00Z", id: "base-3" },
  { completedAt: "2026-12-02T00:00:00Z", id: "base-2" },
];
const walArchivedThrough = "2026-12-04T00:00:00Z";

describe("base backup selection", () => {
  const select = (recoverTo: string) =>
    selectBaseBackup(backups, recoverTo, walArchivedThrough).id;

  it("picks the newest backup at or before the timestamp", () => {
    expect(select("2026-12-02T12:00:00Z")).toBe("base-2");
    expect(select("2026-12-02T00:00:00Z")).toBe("base-2");
    expect(select("2026-12-01T23:59:59.999Z")).toBe("base-1");
    expect(select("2026-12-02T01:00:00+02:00")).toBe("base-1");
  });

  it("includes both ends of the recoverable window and nothing beyond", () => {
    expect(select("2026-12-01T00:00:00Z")).toBe("base-1");
    expect(select(walArchivedThrough)).toBe("base-3");
    expect(() => select("2026-11-30T23:59:59.999Z")).toThrow("No base backup");
    expect(() => select("2026-12-04T00:00:00.001Z")).toThrow("archived WAL");
  });

  it("rejects ambiguous timestamps and unbounded candidate lists", () => {
    expect(() => select("2026-12-02T00:00:00")).toThrow("time zone");
    expect(() => select("yesterday")).toThrow("time zone");
    const many = Array.from(
      { length: restoreRehearsalLimits.maxCandidates + 1 },
      () => backups[0]!,
    );
    expect(() =>
      selectBaseBackup(many, walArchivedThrough, walArchivedThrough),
    ).toThrow("Too many");
  });
});

describe("point-in-time restore rehearsal", () => {
  const checkpoint: RestoreCheckpoint = {
    rowCounts: { "rampspec.organizations": 2, "rampspec.runs": 40 },
    schemaVersion: 15,
  };

  function setup(overrides: Partial<PointInTimeRestoreDriver> = {}) {
    const calls: string[] = [];
    const auditStore = new InMemoryAuditStore();
    const metrics = new Metrics();
    const driver: PointInTimeRestoreDriver = {
      destroy: overrides.destroy ?? ((target) => {
        calls.push(`destroy:${target}`);
        return Promise.resolve();
      }),
      inspect: overrides.inspect ?? (() => {
        calls.push("inspect");
        return Promise.resolve(checkpoint);
      }),
      restore: overrides.restore ?? (({ backupId, recoverTo }) => {
        calls.push(`restore:${backupId}:${recoverTo}`);
        return Promise.resolve();
      }),
    };
    const rehearsal = new PointInTimeRestoreRehearsal({
      auditService: new AuditService(auditStore),
      clock: () => new Date("2026-12-05T00:00:00Z"),
      driver,
      metrics,
    });
    const run = (request: Partial<RestoreRehearsalRequest> = {}) =>
      rehearsal.run({
        actorId: "user-1",
        backups,
        checkpoint,
        organizationId: "org-1",
        recoverTo: "2026-12-02T12:00:00Z",
        requestId: "req-1",
        role: "owner",
        target: "rehearsal_db",
        walArchivedThrough,
        ...request,
      });
    return { audit: () => auditStore.list("org-1"), calls, metrics, run };
  }

  it("restores, validates, cleans up, and audits", async () => {
    const { audit, calls, metrics, run } = setup();
    const report = await run();
    expect(report).toMatchObject({
      backupId: "base-2",
      failures: [],
      mismatches: [],
      status: "passed",
    });
    expect(calls).toEqual([
      "restore:base-2:2026-12-02T12:00:00.000Z",
      "inspect",
      "destroy:rehearsal_db",
    ]);
    expect(await audit()).toMatchObject([
      { action: "recovery.rehearsal", metadata: { status: "passed" } },
    ]);
    expect(metrics.counter("restore_rehearsals_total")).toBe(1);
  });

  it("is repeatable and gives equal inputs the same identifier", async () => {
    const { run } = setup();
    const first = await run();
    const reordered = await run({
      backups: [...backups].reverse(),
      checkpoint: {
        rowCounts: { "rampspec.runs": 40, "rampspec.organizations": 2 },
        schemaVersion: 15,
      },
      recoverTo: "2026-12-02T13:00:00+01:00",
    });
    expect(reordered).toEqual(first);
    const other = await run({ recoverTo: "2026-12-02T12:00:01Z" });
    expect(other.rehearsalId).not.toBe(first.rehearsalId);
  });

  it("fails and names the differing fields on a checkpoint mismatch", async () => {
    const { calls, run } = setup({
      inspect: () =>
        Promise.resolve({
          rowCounts: { "rampspec.organizations": 2 },
          schemaVersion: 14,
        }),
    });
    await expect(run()).resolves.toMatchObject({
      failures: ["checkpoint_mismatch"],
      mismatches: ["schemaVersion", "rowCounts.rampspec.runs"],
      status: "failed",
    });
    expect(calls).toContain("destroy:rehearsal_db");
  });

  it("reports driver failures by phase without leaking their messages", async () => {
    const offline = () =>
      Promise.reject(new Error("postgresql://admin:pw@db.example.test"));
    for (const [overrides, failure] of [
      [{ restore: offline }, "restore_failed"],
      [{ inspect: offline }, "inspect_failed"],
      [{ destroy: offline }, "cleanup_failed"],
    ] as const) {
      const { audit, run } = setup(overrides);
      const report = await run();
      expect(report).toMatchObject({ failures: [failure], status: "failed" });
      expect(JSON.stringify([report, await audit()])).not.toContain("admin:pw");
    }
  });

  it("aborts and cleans up a restore that exceeds the timeout", async () => {
    let aborted = false;
    const { calls, run } = setup({
      restore: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    await expect(run({ timeoutMs: 10 })).resolves.toMatchObject({
      failures: ["timed_out"],
    });
    expect(aborted).toBe(true);
    expect(calls).toEqual(["destroy:rehearsal_db"]);
  });

  it("bounds a cleanup that never settles", async () => {
    const { run } = setup({ destroy: () => new Promise(() => undefined) });
    await expect(run({ timeoutMs: 10 })).resolves.toMatchObject({
      failures: ["cleanup_failed"],
    });
  });

  it("rejects a concurrent rehearsal of one target, then allows it again", async () => {
    const { run } = setup();
    const first = run();
    await expect(run()).rejects.toThrow("already running");
    await expect(run({ target: "rehearsal_db_2" })).resolves.toBeDefined();
    await first;
    await expect(run()).resolves.toMatchObject({ status: "passed" });
  });

  it.each([
    [{ role: "maintainer" }, "Unauthorized"],
    [{ target: "production_db" }, "production"],
    [{ target: "live_copy" }, "production"],
    [{ target: "db; DROP" }, "Invalid restore rehearsal target"],
    [{ timeoutMs: 0 }, "out of bounds"],
    [{ timeoutMs: restoreRehearsalLimits.maxTimeoutMs + 1 }, "out of bounds"],
    [{ checkpoint: { rowCounts: {}, schemaVersion: 15 } }, "checkpoint"],
    [{ checkpoint: { rowCounts: { runs: -1 }, schemaVersion: 15 } }, "checkpoint"],
    [
      {
        recoverTo: "2026-12-05T00:00:00.001Z",
        walArchivedThrough: "2026-12-06T00:00:00Z",
      },
      "future",
    ],
    [{ recoverTo: "2026-12-04T12:00:00Z" }, "archived WAL"],
  ] as const)("rejects %o before touching the driver", async (invalid, message) => {
    const { audit, calls, run } = setup();
    await expect(run(invalid)).rejects.toThrow(message);
    expect(calls).toEqual([]);
    expect(await audit()).toEqual([]);
  });
});
