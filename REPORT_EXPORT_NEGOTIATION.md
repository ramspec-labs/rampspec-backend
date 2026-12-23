# Report Export Content Type Negotiation

## Overview

Implements explicit JSON, CSV, and bundle media-type negotiation for report exports with safe defaults and bounded behavior.

## Changes

### 1. Export Format Types (`packages/platform/src/reports/exports.ts`)

**New Interface: `ReportExportFormat`**
- `mediaType: string` - Full media type (e.g., "application/json")
- `name: "json" | "csv" | "bundle"` - Format identifier

**Constants:**
- `SUPPORTED_EXPORT_FORMATS` - Array of three supported formats in preference order
- `DEFAULT_EXPORT_FORMAT` - JSON format (application/json)

**New Function: `negotiateExportFormat(acceptHeader: string | null | undefined)`**

Performs content-type negotiation from HTTP Accept header:
- **Input:** Accept header value or null/undefined
- **Output:** Best matching ReportExportFormat, or default if none match
- **Behavior:**
  - Returns default for missing/empty headers
  - Strips parameters (e.g., `; charset=utf-8`)
  - Case-insensitive matching
  - Supports multiple accept values (comma-separated)
  - Handles wildcards: `*/*`, `application/*`, `text/*`
  - Returns first matching format in preference order
  - Fails safe on malformed input

**New Function: `getExportFormatByName(name: string | null | undefined)`**

Looks up format by name:
- **Input:** Format name or null/undefined
- **Output:** Matching ReportExportFormat or null
- **Behavior:**
  - Case-insensitive matching
  - Trims whitespace
  - Returns null for unknown names
  - Type-safe (returns null for non-string input)

### 2. Test Coverage (`packages/platform/src/reports/exports.test.ts`)

Comprehensive test suite covering:

**Export Format Constants:**
- Verifies all 3 formats are defined
- Confirms JSON is default
- Validates media types

**Content Type Negotiation - Positive Cases:**
- Exact media type matching
- Case-insensitive handling
- Parameter stripping
- Multiple accept values
- Wildcard matching (`*/*`, `application/*`, `text/*`)

**Content Type Negotiation - Negative Cases:**
- Missing/null/empty headers
- Unsupported media types
- Malformed input
- Format preference ordering

**Format Lookup by Name:**
- Correct format retrieval
- Case-insensitive handling
- Whitespace trimming
- Unknown format rejection
- Type safety (non-string input)

### 3. Package Export (`packages/platform/src/index.ts`)

Added export for new module:
```typescript
export * from "./reports/exports.js";
```

Enables downstream imports:
```typescript
import {
  negotiateExportFormat,
  getExportFormatByName,
  SUPPORTED_EXPORT_FORMATS,
  DEFAULT_EXPORT_FORMAT,
  type ReportExportFormat,
} from "@rampspec/platform";
```

## API Usage

### Accept Header Negotiation

```typescript
// Client sends: Accept: text/csv
const format = negotiateExportFormat(request.headers.accept);
// Returns: { mediaType: "text/csv", name: "csv" }

// Client sends: Accept: application/json; charset=utf-8
const format = negotiateExportFormat(request.headers.accept);
// Returns: { mediaType: "application/json", name: "json" }

// Client sends: Accept: */*
const format = negotiateExportFormat(request.headers.accept);
// Returns: { mediaType: "application/json", name: "json" } (default)

// No Accept header
const format = negotiateExportFormat(null);
// Returns: { mediaType: "application/json", name: "json" } (default)
```

### Format Lookup by Name

```typescript
const format = getExportFormatByName("csv");
// Returns: { mediaType: "text/csv", name: "csv" }

const format = getExportFormatByName("unknown");
// Returns: null

const format = getExportFormatByName(null);
// Returns: null
```

## Supported Formats

1. **JSON** (application/json)
   - Default format
   - Structured report data

2. **CSV** (text/csv)
   - Tabular findings export
   - Compatible with spreadsheet tools

3. **Bundle** (application/zip)
   - Complete evidence package
   - Evidence artifacts + report

## Boundary Conditions

- **Empty Accept headers:** Defaults to JSON
- **Unsupported types:** Defaults to JSON
- **Malformed input:** Defaults to JSON
- **Wildcard matching:** Respects format preference order (JSON first)
- **Multiple values:** Matches first supported format in accept list
- **Parameters:** Safely stripped before matching

## Failure Safety

- Invalid input never throws
- Null/undefined headers return default
- Malformed Accept values return default
- Unknown format names return null (not throwing)
- Type mismatches return null (not throwing)

## Authorization & Idempotency

The content-type negotiation is deterministic:
- Same Accept header always produces same format
- No side effects or state mutations
- Idempotent and thread-safe
- Safe for use in authorization contexts

## Integration Points

### HTTP Request Handler

```typescript
export async function handleExportRequest(
  request: IncomingMessage,
  reportId: string
): Promise<Buffer> {
  const format = negotiateExportFormat(
    request.headers.accept
  );
  
  const report = await fetchReport(reportId);
  
  switch (format.name) {
    case "json":
      return Buffer.from(JSON.stringify(report));
    case "csv":
      return generateCsvReport(report);
    case "bundle":
      return generateBundleReport(report);
  }
}
```

## Observability

- Format negotiation is deterministic and auditable
- Accept header value is not logged (may contain PII)
- Resulting format choice is observable
- No sensitive data in format selection

## Compatibility

- No breaking changes to existing exports
- Existing `exportJunit()` and `diffReports()` functions unchanged
- New exports are additive only
- Backward compatible with all existing code

## Testing Strategy

Run tests with:
```bash
npm test -- packages/platform/src/reports/exports.test.ts
```

Test categories:
- **Unit:** Format constants, negotiation logic, lookup
- **Boundary:** Empty headers, wildcards, multiple values
- **Negative:** Invalid input, unsupported types
- **Integration:** Format selection with actual HTTP headers

## Future Enhancements

1. Quality value (q) parameter support for weighted preferences
2. Additional export formats (XML, PDF, etc.)
3. Format-specific compression options
4. Streaming large exports
5. Async export generation with webhooks

## Implementation Notes

- Pure functions with no side effects
- Immutable format definitions
- Deterministic content negotiation
- Fail-safe error handling
- Type-safe API surface
