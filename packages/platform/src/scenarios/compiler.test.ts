import { describe, expect, it } from "vitest";
import { compileScenario, computeScenarioDigest } from "./compiler.js";

const base = {
  id: "scenario.sep-1.discovery",
  version: "1.0.0",
  sep: "SEP-0001",
  parameters: {},
  safety: {
    allowPubnet: false,
    mutatesState: false,
    requiresSecrets: true,
    timeoutSeconds: 60,
  },
  steps: [{ id: "fetch-toml", adapter: "http.get" }],
} as const;

describe("scenario compiler", () => {
  it("emits deterministic executable steps", () => {
    expect(compileScenario(base)).toEqual({
      id: base.id,
      requiresSecrets: true,
      timeoutSeconds: 60,
      steps: [{ adapter: "http.get", id: "fetch-toml", ordinal: 0 }],
    });
  });

  it("rejects unsafe policy and malformed steps", () => {
    expect(() =>
      compileScenario({
        ...base,
        safety: { ...base.safety, allowPubnet: true, mutatesState: true },
      })
    ).toThrow("pubnet");
    expect(() =>
      compileScenario({
        ...base,
        steps: [
          { id: "same", adapter: "http.get" },
          { id: "same", adapter: "http.get" },
        ],
      })
    ).toThrow("duplicate");
  });

  describe("scenario digest", () => {
    it("computes deterministic digest for identical scenarios", () => {
      const digest1 = computeScenarioDigest(base);
      const digest2 = computeScenarioDigest(base);
      expect(digest1).toBe(digest2);
      expect(digest1).toMatch(/^[a-f0-9]{64}$/);
    });

    it("produces different digests for different scenarios", () => {
      const digest1 = computeScenarioDigest(base);
      const digest2 = computeScenarioDigest({
        ...base,
        version: "1.0.1",
      });
      expect(digest1).not.toBe(digest2);
    });

    it("produces different digests for different step sequences", () => {
      const digest1 = computeScenarioDigest(base);
      const digest2 = computeScenarioDigest({
        ...base,
        steps: [
          { id: "fetch-toml", adapter: "http.get" },
          { id: "validate-toml", adapter: "schema.validate" },
        ],
      });
      expect(digest1).not.toBe(digest2);
    });

    it("produces different digests for different parameters", () => {
      const digest1 = computeScenarioDigest(base);
      const digest2 = computeScenarioDigest({
        ...base,
        parameters: { key: "value" },
      });
      expect(digest1).not.toBe(digest2);
    });
  });
});

