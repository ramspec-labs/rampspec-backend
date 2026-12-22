import { describe, expect, it } from "vitest";

import { generateReport, getReportFinding, isValidFindingId, type GeneratedReport } from "./generate.js";

const report = generateReport({
  evidenceManifestHash: "a".repeat(64),
  findings: [{ id: "target-reachable", status: "pass" }, { id: "sep-1-advertised", status: "warning" }],
  runId: "run_00000000-0000-4000-8000-000000000001",
});

describe("report finding lookup", () => {
  it("records each finding status in report order alongside the finding IDs", () => {
    expect(report.findingIds).toEqual(["target-reachable", "sep-1-advertised"]);
    expect(report.findings).toEqual([{ id: "target-reachable", status: "pass" }, { id: "sep-1-advertised", status: "warning" }]);
    expect(Object.isFrozen(report.findings[0])).toBe(true);
  });

  it("returns exactly the requested finding", () => {
    expect(getReportFinding(report, "sep-1-advertised")).toEqual({ id: "sep-1-advertised", status: "warning" });
    expect(getReportFinding(report, "missing")).toBeUndefined();
  });

  it("rejects malformed and oversized identifiers at the boundary", () => {
    expect(isValidFindingId("a".repeat(128))).toBe(true);
    expect(isValidFindingId("a".repeat(129))).toBe(false);
    expect(isValidFindingId("")).toBe(false);
    expect(isValidFindingId("../report")).toBe(false);
    expect(getReportFinding(report, "target reachable")).toBeUndefined();
  });

  it("returns undefined for reports persisted before findings were recorded", () => {
    const legacy = { ...report, findings: undefined } as unknown as GeneratedReport;
    expect(getReportFinding(legacy, "target-reachable")).toBeUndefined();
  });
});
