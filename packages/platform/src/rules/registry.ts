import { createHash, type KeyObject } from "node:crypto";
import { createId, parseId, type OpaqueId } from "../../../domain/src/index.js";
import { verifyReport, type SignedReport } from "../reports/sign.js";

export interface Rule {
  readonly createdAt: string;
  readonly description: string;
  readonly id: OpaqueId<"rule">;
  readonly key: string;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly status: "active" | "deprecated" | "draft";
  readonly version: number;
}

export interface SignedRulePack {
  readonly rules: readonly Rule[];
  readonly signedReport: SignedReport;
}

export interface PackSignatureVerificationResult {
  readonly valid: boolean;
  readonly signatureValid: boolean;
  readonly digest: string;
  readonly findings: readonly string[];
}

export interface RuleRepository {
  insert(rule: Rule): Promise<void>;
  list(key?: string): Promise<readonly Rule[]>;
  get(id: OpaqueId<"rule">): Promise<Rule | undefined>;
  update(rule: Rule): Promise<void>;
}

export class RuleRegistry {
  private readonly clock: () => Date;
  private readonly repository: RuleRepository;

  constructor(options: {
    readonly repository: RuleRepository;
    readonly clock?: () => Date;
  }) {
    this.repository = options.repository;
    this.clock = options.clock ?? (() => new Date());
  }

  async register(input: {
    readonly key: string;
    readonly description: string;
    readonly schema: Readonly<Record<string, unknown>>;
  }): Promise<Rule> {
    if (!/^[a-z][a-z0-9_.-]{2,127}$/u.test(input.key))
      throw new Error("Invalid rule key.");
    if (!input.description.trim())
      throw new Error("Rule description is required.");

    const versions = await this.repository.list(input.key);
    const rule: Rule = Object.freeze({
      createdAt: this.clock().toISOString(),
      description: input.description.trim(),
      id: createId("rule"),
      key: input.key,
      schema: Object.freeze(structuredClone(input.schema)),
      status: "draft",
      version:
        versions.reduce((max, candidate) => Math.max(max, candidate.version), 0) +
        1,
    });

    await this.repository.insert(rule);
    return rule;
  }

  async publish(id: string): Promise<Rule> {
    const rule = await this.get(id);
    if (rule.status === "deprecated")
      throw new Error("Deprecated rule cannot be published.");

    const published = Object.freeze({ ...rule, status: "active" as const });
    await this.repository.update(published);
    return published;
  }

  async deprecate(id: string): Promise<Rule> {
    const rule = await this.get(id);
    const deprecated = Object.freeze({
      ...rule,
      status: "deprecated" as const,
    });
    await this.repository.update(deprecated);
    return deprecated;
  }

  async importPack(
    pack: SignedRulePack,
    publicKey: KeyObject,
  ): Promise<{ readonly verified: boolean; readonly result: PackSignatureVerificationResult; readonly rulesImported: readonly Rule[] }> {
    const result = verifyPackSignature(pack, publicKey);

    if (!result.valid) {
      return {
        verified: false,
        result,
        rulesImported: [],
      };
    }

    const imported: Rule[] = [];
    for (const rule of pack.rules) {
      await this.repository.insert(rule);
      imported.push(rule);
    }

    return {
      verified: true,
      result,
      rulesImported: imported,
    };
  }

  list(key?: string) {
    return this.repository.list(key);
  }

  private async get(id: string): Promise<Rule> {
    const rule = await this.repository.get(parseId("rule", id));
    if (!rule) throw new Error("Rule not found.");
    return rule;
  }
}

export function verifyPackSignature(
  pack: SignedRulePack,
  publicKey: KeyObject,
): PackSignatureVerificationResult {
  const findings: string[] = [];

  if (!pack || !pack.rules || !Array.isArray(pack.rules)) {
    findings.push("Invalid pack structure: missing rules array.");
    return {
      valid: false,
      signatureValid: false,
      digest: "",
      findings,
    };
  }

  if (pack.rules.length === 0) {
    findings.push("Pack contains no rules.");
  }

  for (const rule of pack.rules) {
    if (!rule.id || !rule.key || !rule.schema || rule.version === undefined) {
      findings.push(`Invalid rule structure: missing required fields.`);
      return {
        valid: false,
        signatureValid: false,
        digest: "",
        findings,
      };
    }
  }

  if (!pack.signedReport || !pack.signedReport.payload) {
    findings.push("Invalid pack: missing signed report.");
    return {
      valid: false,
      signatureValid: false,
      digest: "",
      findings,
    };
  }

  const signatureValid = verifyReport(pack.signedReport, publicKey);

  if (!signatureValid) {
    findings.push("Cryptographic signature verification failed.");
  }

  let digest = "";
  try {
    digest = createHash("sha256")
      .update(pack.signedReport.payload)
      .digest("hex");
  } catch {
    findings.push("Failed to calculate digest.");
  }

  return {
    valid: signatureValid,
    signatureValid,
    digest,
    findings,
  };
}

export class InMemoryRuleRepository implements RuleRepository {
  private readonly rules = new Map<string, Rule>();

  insert(rule: Rule): Promise<void> {
    this.rules.set(rule.id, rule);
    return Promise.resolve();
  }

  list(key?: string) {
    return Promise.resolve(
      [...this.rules.values()]
        .filter((rule) => key === undefined || rule.key === key)
        .sort((a, b) => b.version - a.version),
    );
  }

  get(id: OpaqueId<"rule">) {
    return Promise.resolve(this.rules.get(id));
  }

  update(rule: Rule): Promise<void> {
    this.rules.set(rule.id, rule);
    return Promise.resolve();
  }
}
