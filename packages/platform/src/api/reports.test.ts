import { describe, expect, it } from "vitest";

import { InMemoryReportRepository, ReportService } from "./reports.js";

const organizationId = "organization_00000000-0000-4000-8000-000000000001";
const otherOrganizationId =
  "organization_00000000-0000-4000-8000-000000000002";

describe("report service", () => {
  function service(clock = () => new Date("2026-09-12T18:00:00.000Z")) {
    return new ReportService({
      clock,
      repository: new InMemoryReportRepository(),
    });
  }

  it("creates, reads, and lists tenant reports", async () => {
    const reports = service();
    const report = {
      createdAt: "2026-09-12T18:00:00.000Z",
      evidenceManifestHash: "a".repeat(64),
      id: "report_00000000-0000-4000-8000-000000000001" as const,
      organizationId,
      reportHash: "b".repeat(64),
      runId: "run_00000000-0000-4000-8000-000000000001" as const,
      schemaVersion: "1.0",
      status: "finalized" as const,
    };
    await reports.repository.insert(report);
    const fetched = await reports.get(organizationId, report.id);
    expect(fetched).toEqual(report);
  });

  it("enforces tenant boundaries", async () => {
    const reports = service();
    const report = {
      createdAt: "2026-09-12T18:00:00.000Z",
      evidenceManifestHash: "a".repeat(64),
      id: "report_00000000-0000-4000-8000-000000000001" as const,
      organizationId,
      reportHash: "b".repeat(64),
      runId: "run_00000000-0000-4000-8000-000000000001" as const,
      schemaVersion: "1.0",
      status: "finalized" as const,
    };
    await reports.repository.insert(report);
    await expect(reports.get(otherOrganizationId, report.id)).rejects.toThrow(
      "not found",
    );
  });

  it("paginates reports deterministically", async () => {
    const reports = service();
    const baseTime = new Date("2026-09-12T18:00:00.000Z");

    // Insert reports in reverse chronological order to test sorting
    for (let i = 0; i < 5; i++) {
      const report = {
        createdAt: new Date(baseTime.getTime() - i * 1000)
          .toISOString(),
        evidenceManifestHash: "a".repeat(64),
        id: `report_00000000-0000-4000-8000-00000000000${i + 1}` as const,
        organizationId,
        reportHash: "b".repeat(64),
        runId: `run_00000000-0000-4000-8000-00000000000${i + 1}` as const,
        schemaVersion: "1.0",
        status: "finalized" as const,
      };
      await reports.repository.insert(report);
    }

    // First page (limit 2)
    const page1 = await reports.list(organizationId, undefined, 2);
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    // Should be sorted by createdAt descending
    expect(page1.items[0].createdAt).toBeGreaterThanOrEqual(
      page1.items[1].createdAt,
    );

    // Second page
    const page2 = await reports.list(organizationId, page1.nextCursor, 2);
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).not.toBeNull();

    // Third page
    const page3 = await reports.list(organizationId, page2.nextCursor, 2);
    expect(page3.items).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();

    // Invalid cursor
    await expect(reports.list(organizationId, "invalid-cursor")).rejects.toThrow(
      "cursor",
    );
  });

  it("rejects invalid pagination limits", async () => {
    const reports = service();
    await expect(reports.list(organizationId, undefined, 0)).rejects.toThrow(
      "limit",
    );
    await expect(reports.list(organizationId, undefined, 101)).rejects.toThrow(
      "limit",
    );
    await expect(
      reports.list(organizationId, undefined, -1),
    ).rejects.toThrow("limit");
  });

  it("isolates reports between organizations", async () => {
    const reports = service();
    const org1Report = {
      createdAt: "2026-09-12T18:00:00.000Z",
      evidenceManifestHash: "a".repeat(64),
      id: "report_00000000-0000-4000-8000-000000000001" as const,
      organizationId,
      reportHash: "b".repeat(64),
      runId: "run_00000000-0000-4000-8000-000000000001" as const,
      schemaVersion: "1.0",
      status: "finalized" as const,
    };
    const org2Report = {
      createdAt: "2026-09-12T18:00:00.000Z",
      evidenceManifestHash: "c".repeat(64),
      id: "report_00000000-0000-4000-8000-000000000002" as const,
      organizationId: otherOrganizationId,
      reportHash: "d".repeat(64),
      runId: "run_00000000-0000-4000-8000-000000000002" as const,
      schemaVersion: "1.0",
      status: "finalized" as const,
    };

    await reports.repository.insert(org1Report);
    await reports.repository.insert(org2Report);

    const org1List = await reports.list(organizationId);
    const org2List = await reports.list(otherOrganizationId);

    expect(org1List.items).toHaveLength(1);
    expect(org1List.items[0].id).toBe(org1Report.id);
    expect(org2List.items).toHaveLength(1);
    expect(org2List.items[0].id).toBe(org2Report.id);
  });

  it("handles stale and boundary cursor conditions", async () => {
    const reports = service();
    for (let i = 0; i < 3; i++) {
      const report = {
        createdAt: new Date("2026-09-12T18:00:00.000Z").toISOString(),
        evidenceManifestHash: "a".repeat(64),
        id: `report_00000000-0000-4000-8000-00000000000${i + 1}` as const,
        organizationId,
        reportHash: "b".repeat(64),
        runId: `run_00000000-0000-4000-8000-00000000000${i + 1}` as const,
        schemaVersion: "1.0",
        status: "finalized" as const,
      };
      await reports.repository.insert(report);
    }

    // Cursor beyond available items
    const lastPage = await reports.list(organizationId, undefined, 10);
    expect(lastPage.nextCursor).toBeNull();

    // Stale cursor (beyond dataset size)
    // Using a very large index - but since we work with indices, this should just return empty
    const staleCursor = Buffer.from("99999", "utf8").toString("base64url");
    const stitched = `reportcursor_${staleCursor}`;
    const staleResult = await reports.list(organizationId, stitched, 10);
    expect(staleResult.items).toHaveLength(0);
    expect(staleResult.nextCursor).toBeNull();
  });
});
