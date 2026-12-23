import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signReport } from "../reports/sign.js";
import {
  InMemoryRuleRepository,
  RuleRegistry,
  verifyPackSignature,
  type Rule,
  type SignedRulePack,
} from "./registry.js";

describe("rule registry", () => {
  it("versions immutable drafts and publishes/deprecates them", async () => {
    const registry = new RuleRegistry({
      repository: new InMemoryRuleRepository(),
    });
    const first = await registry.register({
      key: "stellar.payment",
      description: "Payment rule",
      schema: { type: "object" },
    });
    const second = await registry.register({
      key: "stellar.payment",
      description: "Payment v2",
      schema: { type: "object", required: ["amount"] },
    });
    expect(second.version).toBe(2);
    expect((await registry.publish(first.id)).status).toBe("active");
    expect((await registry.deprecate(first.id)).status).toBe("deprecated");
    await expect(registry.publish(first.id)).rejects.toThrow("Deprecated");
  });

  it("rejects malformed keys and empty descriptions", async () => {
    const registry = new RuleRegistry({
      repository: new InMemoryRuleRepository(),
    });
    await expect(
      registry.register({ key: "x", description: "ok", schema: {} }),
    ).rejects.toThrow("key");
    await expect(
      registry.register({ key: "valid.rule", description: " ", schema: {} }),
    ).rejects.toThrow("description");
  });
});

describe("rule pack signature verification", () => {
  describe("verifyPackSignature", () => {
    it("verifies valid signed rule packs", () => {
      const keys = generateKeyPairSync("ed25519");
      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = { rules, signedReport: signed };

      const result = verifyPackSignature(pack, keys.publicKey);

      expect(result.valid).toBe(true);
      expect(result.signatureValid).toBe(true);
      expect(result.digest).toBeDefined();
      expect(result.digest.length).toBe(64); // sha256 hex
      expect(result.findings).toHaveLength(0);
    });

    it("detects invalid signatures", () => {
      const keys = generateKeyPairSync("ed25519");
      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = {
        rules,
        signedReport: { ...signed, payload: `${signed.payload}x` },
      };

      const result = verifyPackSignature(pack, keys.publicKey);

      expect(result.valid).toBe(false);
      expect(result.signatureValid).toBe(false);
      expect(result.findings.length).toBeGreaterThan(0);
      expect(result.findings.some((f) => f.includes("signature"))).toBe(true);
    });

    it("fails safely on malformed pack structure", () => {
      const keys = generateKeyPairSync("ed25519");

      const result = verifyPackSignature(
        { rules: undefined as any, signedReport: {} as any },
        keys.publicKey,
      );

      expect(result.valid).toBe(false);
      expect(result.signatureValid).toBe(false);
      expect(
        result.findings.some((f) => f.includes("Invalid pack structure")),
      ).toBe(true);
    });

    it("fails safely on empty rules array", () => {
      const keys = generateKeyPairSync("ed25519");
      const signed = signReport({ rules: [] }, keys.privateKey);
      const pack: SignedRulePack = {
        rules: [],
        signedReport: signed,
      };

      const result = verifyPackSignature(pack, keys.publicKey);

      expect(result.valid).toBe(false);
      expect(result.findings.some((f) => f.includes("no rules"))).toBe(true);
    });

    it("validates rule structure", () => {
      const keys = generateKeyPairSync("ed25519");
      const malformedRules: any[] = [
        {
          id: "rule_1",
          key: "stellar.payment",
          // missing schema
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const signed = signReport({ rules: malformedRules }, keys.privateKey);
      const pack: SignedRulePack = {
        rules: malformedRules,
        signedReport: signed,
      };

      const result = verifyPackSignature(pack, keys.publicKey);

      expect(result.valid).toBe(false);
      expect(
        result.findings.some((f) => f.includes("Invalid rule structure")),
      ).toBe(true);
    });

    it("detects missing signed report", () => {
      const keys = generateKeyPairSync("ed25519");
      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const pack: SignedRulePack = {
        rules,
        signedReport: undefined as any,
      };

      const result = verifyPackSignature(pack, keys.publicKey);

      expect(result.valid).toBe(false);
      expect(
        result.findings.some((f) => f.includes("missing signed report")),
      ).toBe(true);
    });

    it("calculates deterministic digest", () => {
      const keys = generateKeyPairSync("ed25519");
      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: "2024-01-01T00:00:00Z",
        },
      ];

      const packData = { rules };
      const signed1 = signReport(packData, keys.privateKey);
      const pack1: SignedRulePack = { rules, signedReport: signed1 };

      const signed2 = signReport(packData, keys.privateKey);
      const pack2: SignedRulePack = { rules, signedReport: signed2 };

      const result1 = verifyPackSignature(pack1, keys.publicKey);
      const result2 = verifyPackSignature(pack2, keys.publicKey);

      expect(result1.digest).toBe(result2.digest);
    });
  });

  describe("RuleRegistry.importPack", () => {
    it("imports valid signed rule packs", async () => {
      const keys = generateKeyPairSync("ed25519");
      const registry = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = { rules, signedReport: signed };

      const result = await registry.importPack(pack, keys.publicKey);

      expect(result.verified).toBe(true);
      expect(result.result.valid).toBe(true);
      expect(result.rulesImported).toHaveLength(1);
      expect(result.rulesImported[0].key).toBe("stellar.payment");

      const listed = await registry.list("stellar.payment");
      expect(listed).toHaveLength(1);
    });

    it("rejects invalid pack signatures", async () => {
      const keys = generateKeyPairSync("ed25519");
      const registry = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = {
        rules,
        signedReport: { ...signed, payload: `${signed.payload}x` },
      };

      const result = await registry.importPack(pack, keys.publicKey);

      expect(result.verified).toBe(false);
      expect(result.result.valid).toBe(false);
      expect(result.rulesImported).toHaveLength(0);

      const listed = await registry.list("stellar.payment");
      expect(listed).toHaveLength(0);
    });

    it("imports multiple rules from a pack", async () => {
      const keys = generateKeyPairSync("ed25519");
      const registry = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
        {
          id: "rule_2" as any,
          key: "stellar.transaction",
          description: "Transaction rule",
          schema: { type: "object" },
          version: 1,
          status: "draft",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = { rules, signedReport: signed };

      const result = await registry.importPack(pack, keys.publicKey);

      expect(result.verified).toBe(true);
      expect(result.rulesImported).toHaveLength(2);

      const paymentRules = await registry.list("stellar.payment");
      const txRules = await registry.list("stellar.transaction");
      expect(paymentRules).toHaveLength(1);
      expect(txRules).toHaveLength(1);
    });

    it("fails safely without importing on invalid signature", async () => {
      const keys1 = generateKeyPairSync("ed25519");
      const keys2 = generateKeyPairSync("ed25519");
      const registry = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys1.privateKey);
      const pack: SignedRulePack = { rules, signedReport: signed };

      // Try to verify with different key
      const result = await registry.importPack(pack, keys2.publicKey);

      expect(result.verified).toBe(false);
      expect(result.rulesImported).toHaveLength(0);

      const listed = await registry.list("stellar.payment");
      expect(listed).toHaveLength(0);
    });

    it("verifies pack with metadata signature info", async () => {
      const keys = generateKeyPairSync("ed25519");
      const registry = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: new Date().toISOString(),
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey, {
        keyId: "key-prod-1",
        activationVersion: 1,
      });
      const pack: SignedRulePack = { rules, signedReport: signed };

      const result = await registry.importPack(pack, keys.publicKey);

      expect(result.verified).toBe(true);
      expect(result.result.valid).toBe(true);
      expect(result.rulesImported).toHaveLength(1);
    });

    it("produces deterministic import results", async () => {
      const keys = generateKeyPairSync("ed25519");
      const registry1 = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });
      const registry2 = new RuleRegistry({
        repository: new InMemoryRuleRepository(),
      });

      const rules: Rule[] = [
        {
          id: "rule_1" as any,
          key: "stellar.payment",
          description: "Payment rule",
          schema: { type: "object" },
          version: 1,
          status: "active",
          createdAt: "2024-01-01T00:00:00Z",
        },
      ];

      const packData = { rules };
      const signed = signReport(packData, keys.privateKey);
      const pack: SignedRulePack = { rules, signedReport: signed };

      const result1 = await registry1.importPack(pack, keys.publicKey);
      const result2 = await registry2.importPack(pack, keys.publicKey);

      expect(result1.verified).toBe(result2.verified);
      expect(result1.result.digest).toBe(result2.result.digest);
      expect(result1.rulesImported).toHaveLength(result2.rulesImported.length);
    });
  });
});
