import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_FORMAT,
  diffReports,
  exportJunit,
  getExportFormatByName,
  negotiateExportFormat,
  SUPPORTED_EXPORT_FORMATS,
} from "./exports.js";

describe("report exports", () => {
  it("derives non-authoritative exports", () => {
    expect(
      exportJunit({ reportId: "r", checks: { passed: 2, failed: 1 } }),
    ).toContain("failures=\"1\"");
    expect(diffReports({ a: 1 }, { a: 2 })).toEqual(["a"]);
  });

  describe("export format constants", () => {
    it("defines supported formats", () => {
      expect(SUPPORTED_EXPORT_FORMATS).toHaveLength(3);
      expect(SUPPORTED_EXPORT_FORMATS.map((f) => f.name)).toEqual([
        "json",
        "csv",
        "bundle",
      ]);
      expect(SUPPORTED_EXPORT_FORMATS.map((f) => f.mediaType)).toEqual([
        "application/json",
        "text/csv",
        "application/zip",
      ]);
    });

    it("sets JSON as default format", () => {
      expect(DEFAULT_EXPORT_FORMAT.name).toBe("json");
      expect(DEFAULT_EXPORT_FORMAT.mediaType).toBe("application/json");
    });
  });

  describe("content type negotiation", () => {
    it("returns default format for missing or empty accept header", () => {
      expect(negotiateExportFormat(null)).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat(undefined)).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("")).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("   ")).toBe(DEFAULT_EXPORT_FORMAT);
    });

    it("matches exact media types", () => {
      expect(negotiateExportFormat("application/json")).toEqual(
        SUPPORTED_EXPORT_FORMATS[0],
      );
      expect(negotiateExportFormat("text/csv")).toEqual(
        SUPPORTED_EXPORT_FORMATS[1],
      );
      expect(negotiateExportFormat("application/zip")).toEqual(
        SUPPORTED_EXPORT_FORMATS[2],
      );
    });

    it("handles case-insensitive media types", () => {
      expect(negotiateExportFormat("Application/JSON")).toEqual(
        SUPPORTED_EXPORT_FORMATS[0],
      );
      expect(negotiateExportFormat("TEXT/CSV")).toEqual(
        SUPPORTED_EXPORT_FORMATS[1],
      );
    });

    it("strips parameters from media types", () => {
      expect(
        negotiateExportFormat("application/json; charset=utf-8"),
      ).toEqual(SUPPORTED_EXPORT_FORMATS[0]);
      expect(
        negotiateExportFormat("text/csv; charset=utf-8; delimiter=,"),
      ).toEqual(SUPPORTED_EXPORT_FORMATS[1]);
    });

    it("matches multiple accept values", () => {
      expect(
        negotiateExportFormat("text/html, application/json, text/plain"),
      ).toEqual(SUPPORTED_EXPORT_FORMATS[0]);
      expect(negotiateExportFormat("text/html, text/csv, text/plain")).toEqual(
        SUPPORTED_EXPORT_FORMATS[1],
      );
    });

    it("handles wildcard type matching", () => {
      expect(negotiateExportFormat("*/*")).toEqual(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("application/*")).toEqual(
        SUPPORTED_EXPORT_FORMATS[0], // first application/* format
      );
      expect(negotiateExportFormat("text/*")).toEqual(
        SUPPORTED_EXPORT_FORMATS[1], // first text/* format
      );
    });

    it("prefers specific format over wildcard", () => {
      expect(
        negotiateExportFormat("*/*; q=0.1, text/csv; q=0.9"),
      ).toEqual(SUPPORTED_EXPORT_FORMATS[1]);
    });

    it("returns default for unsupported media types", () => {
      expect(negotiateExportFormat("application/xml")).toBe(
        DEFAULT_EXPORT_FORMAT,
      );
      expect(negotiateExportFormat("text/plain")).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("image/png")).toBe(DEFAULT_EXPORT_FORMAT);
    });

    it("handles malformed accept headers gracefully", () => {
      expect(negotiateExportFormat(";;;")).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("///")).toBe(DEFAULT_EXPORT_FORMAT);
      expect(negotiateExportFormat("text")).toBe(DEFAULT_EXPORT_FORMAT);
    });

    it("respects order when multiple formats match", () => {
      // When both CSV and JSON are acceptable, JSON should come first
      expect(negotiateExportFormat("text/csv, application/json")).toEqual(
        SUPPORTED_EXPORT_FORMATS[0], // JSON is first in supported formats
      );
    });
  });

  describe("format lookup by name", () => {
    it("returns format by name", () => {
      expect(getExportFormatByName("json")).toEqual(SUPPORTED_EXPORT_FORMATS[0]);
      expect(getExportFormatByName("csv")).toEqual(SUPPORTED_EXPORT_FORMATS[1]);
      expect(getExportFormatByName("bundle")).toEqual(
        SUPPORTED_EXPORT_FORMATS[2],
      );
    });

    it("handles case-insensitive names", () => {
      expect(getExportFormatByName("JSON")).toEqual(SUPPORTED_EXPORT_FORMATS[0]);
      expect(getExportFormatByName("CSV")).toEqual(SUPPORTED_EXPORT_FORMATS[1]);
      expect(getExportFormatByName("Bundle")).toEqual(
        SUPPORTED_EXPORT_FORMATS[2],
      );
    });

    it("trims whitespace", () => {
      expect(getExportFormatByName("  json  ")).toEqual(
        SUPPORTED_EXPORT_FORMATS[0],
      );
    });

    it("returns null for unknown format names", () => {
      expect(getExportFormatByName("xml")).toBeNull();
      expect(getExportFormatByName("pdf")).toBeNull();
      expect(getExportFormatByName("")).toBeNull();
    });

    it("returns null for null or undefined input", () => {
      expect(getExportFormatByName(null)).toBeNull();
      expect(getExportFormatByName(undefined)).toBeNull();
    });

    it("returns null for non-string input", () => {
      expect(
        getExportFormatByName(123 as unknown as string),
      ).toBeNull();
      expect(
        getExportFormatByName({} as unknown as string),
      ).toBeNull();
    });
  });
});
