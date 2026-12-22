import { createId, type OpaqueId } from "../../../domain/src/index.js";
export interface FindingSummary { readonly status: "fail" | "not_applicable" | "pass" | "skipped" | "warning"; }
/** One finding as recorded in a report, in report order. */
export interface ReportFinding { readonly id: string; readonly status: FindingSummary["status"]; }
/** Maximum length of a finding identifier accepted by {@link getReportFinding}. */
export const REPORT_FINDING_ID_MAX_LENGTH = 128;
const FINDING_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
export interface GeneratedReport { readonly evidenceManifestHash: string; readonly findingIds: readonly string[]; readonly findings: readonly ReportFinding[]; readonly generatedAt: string; readonly reportId: OpaqueId<"report">; readonly runId: OpaqueId<"run">; readonly summary: { readonly failed: number; readonly passed: number; readonly skipped: number; readonly warnings: number }; }
export function generateReport(input: { readonly runId: string; readonly evidenceManifestHash: string; readonly findings: readonly (FindingSummary & { readonly id: string })[]; readonly clock?: () => Date }): GeneratedReport { if (!/^[0-9a-f]{64}$/u.test(input.evidenceManifestHash)) throw new Error("Invalid evidence manifest hash."); const summary = input.findings.reduce((result, finding) => { if (finding.status === "fail") result.failed += 1; else if (finding.status === "pass") result.passed += 1; else if (finding.status === "warning") result.warnings += 1; else if (finding.status === "skipped" || finding.status === "not_applicable") result.skipped += 1; return result; }, { failed: 0, passed: 0, skipped: 0, warnings: 0 }); return Object.freeze({ evidenceManifestHash: input.evidenceManifestHash, findingIds: Object.freeze(input.findings.map((finding) => finding.id)), findings: Object.freeze(input.findings.map((finding) => Object.freeze({ id: finding.id, status: finding.status }))), generatedAt: (input.clock ?? (() => new Date()))().toISOString(), reportId: createId("report"), runId: input.runId as OpaqueId<"run">, summary }); }

/** Whether `findingId` is a well-formed, bounded finding identifier. */
export function isValidFindingId(findingId: string): boolean {
  return findingId.length <= REPORT_FINDING_ID_MAX_LENGTH && FINDING_ID_PATTERN.test(findingId);
}

/**
 * Returns one finding from a report without exposing the rest of the
 * document, or undefined when the identifier is malformed or not part of the
 * report. Reports generated before findings were recorded return undefined.
 */
export function getReportFinding(report: GeneratedReport, findingId: string): ReportFinding | undefined {
  if (!isValidFindingId(findingId)) return undefined;
  // Records persisted before findings were stored carry no findings array.
  const findings: readonly ReportFinding[] | undefined = report.findings;
  return findings?.find((finding) => finding.id === findingId);
}
