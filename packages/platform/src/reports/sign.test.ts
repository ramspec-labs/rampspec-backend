import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  signReport,
  verifyReport,
  verifyReportBundle,
  createVerificationReceipt,
  signVerificationReceipt,
  verifySignedReceipt,
  verifyAndParseSignedReceipt,
  type ReportVerificationResult,
} from "./sign.js";

describe("report signing", () => {
  it("signs and verifies canonical report payloads", () => {
    const keys = generateKeyPairSync("ed25519");
    const signed = signReport(
      { reportId: "report_1", summary: { passed: 1 } },
      keys.privateKey,
    );
    expect(verifyReport(signed, keys.publicKey)).toBe(true);
    expect(
      verifyReport({ ...signed, payload: `${signed.payload}x` }, keys.publicKey),
    ).toBe(false);
  });

  describe("report bundle verification endpoint logic", () => {
    it("verifies valid signed report bundles deterministically", () => {
      const keys = generateKeyPairSync("ed25519");
      const reportData = { reportId: "report_valid", status: "passed" };
      const signed = signReport(reportData, keys.privateKey);

      const result = verifyReportBundle({
        bundle: {
          keyRef: "key-1",
          signedReport: signed,
        },
        resolveKey: (ref) => (ref === "key-1" ? keys.publicKey : undefined),
      });

      expect(result.valid).toBe(true);
      expect(result.signatureValid).toBe(true);
      expect(result.schemaValid).toBe(true);
      expect(result.digest).toBeDefined();
      expect(result.findings.some((f) => f.code === "VALID")).toBe(true);
    });

    it("verifies digest when expectedDigest is supplied", () => {
      const keys = generateKeyPairSync("ed25519");
      const signed = signReport({ test: 123 }, keys.privateKey);

      const successResult = verifyReportBundle({
        bundle: {
          keyRef: "key-1",
          signedReport: signed,
        },
        resolveKey: () => keys.publicKey,
      });

      const mismatchResult = verifyReportBundle({
        bundle: {
          expectedDigest: "0000000000000000000000000000000000000000000000000000000000000000",
          keyRef: "key-1",
          signedReport: signed,
        },
        resolveKey: () => keys.publicKey,
      });

      expect(successResult.valid).toBe(true);
      expect(mismatchResult.valid).toBe(false);
      expect(mismatchResult.findings.some((f) => f.code === "DIGEST_MISMATCH")).toBe(true);
    });

    it("fails safely on oversized bundles without invoking crypto verify", () => {
      const keys = generateKeyPairSync("ed25519");
      const signed = signReport({ large: "payload" }, keys.privateKey);

      const result = verifyReportBundle({
        bundle: {
          signedReport: signed,
        },
        maxBundleBytes: 10, // very small bound
      });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "BUNDLE_TOO_LARGE")).toBe(true);
    });

    it("fails safely on malformed JSON payload", () => {
      const result = verifyReportBundle({
        bundle: {
          signedReport: {
            algorithm: "ed25519",
            payload: "{invalid-json",
            signature: "sig",
          },
        },
      });

      expect(result.valid).toBe(false);
      expect(result.schemaValid).toBe(false);
      expect(result.findings.some((f) => f.code === "INVALID_PAYLOAD_JSON")).toBe(true);
    });

    it("detects invalid algorithm and unresolved key references", () => {
      const resultAlgo = verifyReportBundle({
        bundle: {
          signedReport: {
            algorithm: "rsa-sha256",
            payload: JSON.stringify({ a: 1 }),
            signature: "sig",
          },
        },
      });
      expect(resultAlgo.findings.some((f) => f.code === "INVALID_ALGORITHM")).toBe(true);

      const resultKey = verifyReportBundle({
        bundle: {
          keyRef: "missing-key",
          signedReport: {
            algorithm: "ed25519",
            payload: JSON.stringify({ a: 1 }),
            signature: "sig",
          },
        },
        resolveKey: () => undefined,
      });
      expect(resultKey.findings.some((f) => f.code === "KEY_NOT_FOUND")).toBe(true);
    });
  });

  describe("verification receipt signing and verification", () => {
    it("creates and signs valid verification receipts", () => {
      const keys = generateKeyPairSync("ed25519");
      const verificationResult: ReportVerificationResult = {
        valid: true,
        findings: [
          { code: "VALID", message: "Report is valid", severity: "info" },
        ],
        digest: "abc123",
        schemaValid: true,
        signatureValid: true,
      };

      const receipt = createVerificationReceipt(
        verificationResult,
        "abc123",
        "key-1",
        1,
      );

      expect(receipt.receiptId).toBeDefined();
      expect(receipt.reportDigest).toBe("abc123");
      expect(receipt.verificationStatus).toBe("valid");
      expect(receipt.signatureValid).toBe(true);
      expect(receipt.schemaValid).toBe(true);
      expect(receipt.keyId).toBe("key-1");
      expect(receipt.activationVersion).toBe(1);
      expect(receipt.errorCount).toBe(0);
      expect(receipt.warningCount).toBe(0);

      const signed = signVerificationReceipt(receipt, keys.privateKey, {
        keyId: "key-1",
        activationVersion: 1,
      });

      expect(signed.algorithm).toBe("ed25519");
      expect(signed.payload).toBeDefined();
      expect(signed.signature).toBeDefined();
      expect(verifySignedReceipt(signed, keys.publicKey)).toBe(true);
    });

    it("detects invalid signed receipts", () => {
      const keys = generateKeyPairSync("ed25519");
      const other = generateKeyPairSync("ed25519");

      const receipt = {
        receiptId: "receipt_123",
        reportDigest: "digest123",
        verificationStatus: "valid" as const,
        signatureValid: true,
        schemaValid: true,
        verifiedAt: new Date().toISOString(),
        errorCount: 0,
        warningCount: 0,
      };

      const signed = signVerificationReceipt(receipt, keys.privateKey);

      // Should fail with wrong key
      expect(verifySignedReceipt(signed, other.publicKey)).toBe(false);

      // Should fail with tampered payload
      const tampered = {
        ...signed,
        payload: JSON.stringify({
          ...receipt,
          verificationStatus: "invalid",
        }),
      };
      expect(verifySignedReceipt(tampered, keys.publicKey)).toBe(false);
    });

    it("verifies and parses signed receipts deterministically", () => {
      const keys = generateKeyPairSync("ed25519");
      const verificationResult: ReportVerificationResult = {
        valid: true,
        findings: [
          { code: "VALID", message: "Report is valid", severity: "info" },
        ],
        digest: "abc123",
        schemaValid: true,
        signatureValid: true,
      };

      const receipt = createVerificationReceipt(verificationResult, "abc123");
      const signed = signVerificationReceipt(receipt, keys.privateKey, {
        keyId: "key-1",
      });

      const result = verifyAndParseSignedReceipt({
        signed,
        resolveKey: (keyRef) => (keyRef === "key-1" ? keys.publicKey : undefined),
      });

      expect(result.valid).toBe(true);
      expect(result.receipt).toBeDefined();
      expect(result.receipt?.reportDigest).toBe("abc123");
      expect(result.receipt?.verificationStatus).toBe("valid");
      expect(result.findings.some((f) => f.code === "VALID")).toBe(true);
    });

    it("fails safely on oversized receipt payloads", () => {
      const keys = generateKeyPairSync("ed25519");
      const largeReceipt = {
        receiptId: "receipt_123",
        reportDigest: "digest123",
        verificationStatus: "valid" as const,
        signatureValid: true,
        schemaValid: true,
        verifiedAt: new Date().toISOString(),
        errorCount: 0,
        warningCount: 0,
      };

      const signed = signVerificationReceipt(largeReceipt, keys.privateKey);

      const result = verifyAndParseSignedReceipt({
        signed,
        maxPayloadBytes: 10, // very small bound
        resolveKey: () => keys.publicKey,
      });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "BUNDLE_TOO_LARGE")).toBe(
        true,
      );
    });

    it("fails safely on malformed receipt payloads", () => {
      const signed = {
        algorithm: "ed25519" as const,
        payload: "{invalid-json",
        signature: "sig",
      };

      const result = verifyAndParseSignedReceipt({ signed });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "INVALID_PAYLOAD_JSON")).toBe(true);
    });

    it("detects missing required receipt fields", () => {
      const keys = generateKeyPairSync("ed25519");
      const incompleteReceipt = {
        receiptId: "receipt_123",
        // missing other required fields
      };

      const signed = {
        algorithm: "ed25519" as const,
        payload: JSON.stringify(incompleteReceipt),
        signature: "sig",
      };

      const result = verifyAndParseSignedReceipt({ signed });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "INVALID_PAYLOAD_JSON")).toBe(true);
    });

    it("counts errors and warnings from verification findings", () => {
      const verificationResult: ReportVerificationResult = {
        valid: false,
        findings: [
          {
            code: "INVALID_SIGNATURE",
            message: "Signature invalid",
            severity: "error",
          },
          {
            code: "DIGEST_MISMATCH",
            message: "Digest mismatch",
            severity: "error",
          },
          {
            code: "KEY_UNRESOLVED",
            message: "Key unresolved",
            severity: "warning",
          },
        ],
        digest: "abc123",
        schemaValid: false,
        signatureValid: false,
      };

      const receipt = createVerificationReceipt(verificationResult, "abc123");

      expect(receipt.verificationStatus).toBe("invalid");
      expect(receipt.errorCount).toBe(2);
      expect(receipt.warningCount).toBe(1);
    });

    it("handles missing key reference gracefully", () => {
      const keys = generateKeyPairSync("ed25519");
      const receipt = {
        receiptId: "receipt_123",
        reportDigest: "digest123",
        verificationStatus: "valid" as const,
        signatureValid: true,
        schemaValid: true,
        verifiedAt: new Date().toISOString(),
        errorCount: 0,
        warningCount: 0,
      };

      const signed = signVerificationReceipt(receipt, keys.privateKey);

      const result = verifyAndParseSignedReceipt({
        signed,
        resolveKey: () => undefined,
      });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "KEY_NOT_FOUND")).toBe(true);
    });

    it("detects invalid algorithm in signed receipts", () => {
      const signed = {
        algorithm: "rsa-sha256" as const,
        payload: JSON.stringify({
          receiptId: "receipt_123",
          reportDigest: "digest123",
          verificationStatus: "valid",
          signatureValid: true,
          schemaValid: true,
          verifiedAt: new Date().toISOString(),
          errorCount: 0,
          warningCount: 0,
        }),
        signature: "sig",
      };

      const result = verifyAndParseSignedReceipt({ signed });

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.code === "INVALID_ALGORITHM")).toBe(true);
    });
  });
