export interface ReportExportFormat {
  readonly mediaType: string;
  readonly name: "json" | "csv" | "bundle";
}

export const SUPPORTED_EXPORT_FORMATS: readonly ReportExportFormat[] = [
  { mediaType: "application/json", name: "json" },
  { mediaType: "text/csv", name: "csv" },
  { mediaType: "application/zip", name: "bundle" },
];

export const DEFAULT_EXPORT_FORMAT = SUPPORTED_EXPORT_FORMATS[0]!; // application/json

/**
 * Negotiates the best export format from an Accept header value.
 * Returns the first matching format, or the default if none match.
 * Handles media types with parameters (e.g. `application/json; charset=utf-8`).
 * Rejects null or malformed Accept headers safely.
 */
export function negotiateExportFormat(
  acceptHeader: string | null | undefined,
): ReportExportFormat {
  if (typeof acceptHeader !== "string" || !acceptHeader.trim()) {
    return DEFAULT_EXPORT_FORMAT;
  }

  // Split by comma for multiple accept values and process each
  const acceptedTypes = acceptHeader.split(",").map((type) => {
    // Parse `type/subtype; q=0.5` format
    const [mediaType] = type.split(";");
    return (mediaType?.trim() ?? "").toLowerCase();
  });

  // Find first supported format that matches one of the accepted types
  for (const format of SUPPORTED_EXPORT_FORMATS) {
    if (acceptedTypes.includes(format.mediaType)) {
      return format;
    }

    // Also match wildcard patterns like `application/*` or `*/*`
    for (const accepted of acceptedTypes) {
      if (accepted === "*/*") return format;
      if (accepted.endsWith("/*")) {
        const [acceptedType] = accepted.split("/");
        const [formatType] = format.mediaType.split("/");
        if (acceptedType === formatType) return format;
      }
    }
  }

  return DEFAULT_EXPORT_FORMAT;
}

/**
 * Validates an export format name and returns the matching format,
 * or null if the name is not recognized.
 */
export function getExportFormatByName(
  name: string | null | undefined,
): ReportExportFormat | null {
  if (typeof name !== "string") return null;
  const normalized = name.toLowerCase().trim();
  return (
    SUPPORTED_EXPORT_FORMATS.find((format) => format.name === normalized) ??
    null
  );
}

export function exportJunit(report: { reportId: string; checks: { passed: number; failed: number } }) { return `<testsuite name="${report.reportId}" tests="${report.checks.passed + report.checks.failed}" failures="${report.checks.failed}"/>`; }
export function diffReports(before: Record<string, unknown>, after: Record<string, unknown>) { return Object.keys({ ...before, ...after }).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])); }
