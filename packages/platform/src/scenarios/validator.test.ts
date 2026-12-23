import { describe, expect, it } from "vitest";
import { validateScenario } from "./validator.js";

const validScenario = {
  schemaVersion: "1.0.0",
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

describe("scenario validator", () => {
  describe("positive cases", () => {
    it("validates a correct scenario", () => {
      const result = validateScenario(validScenario);
      expect(result.valid).toBe(true);
      expect(result.diagnostics).toHaveLength(0);
    });

    it("accepts scenarios with extensions", () => {
      const result = validateScenario({
        ...validScenario,
        extensions: { "custom.metadata": "value" },
      });
      expect(result.valid).toBe(true);
    });

    it("accepts scenarios with parameters", () => {
      const result = validateScenario({
        ...validScenario,
        parameters: { timeout: 30, retries: 3 },
      });
      expect(result.valid).toBe(true);
    });

    it("accepts scenarios with multiple steps", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [
          { id: "step-one", adapter: "http.get" },
          { id: "step-two", adapter: "json.parse" },
        ],
      });
      expect(result.valid).toBe(true);
    });

    it("accepts timeoutSeconds at boundary values", () => {
      const min = validateScenario({
        ...validScenario,
        safety: { ...validScenario.safety, timeoutSeconds: 1 },
      });
      expect(min.valid).toBe(true);

      const max = validateScenario({
        ...validScenario,
        safety: { ...validScenario.safety, timeoutSeconds: 3600 },
      });
      expect(max.valid).toBe(true);
    });
  });

  describe("negative cases - missing required fields", () => {
    it("rejects missing schemaVersion", () => {
      const { schemaVersion, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "schemaVersion",
          severity: "error",
        })
      );
    });

    it("rejects missing id", () => {
      const { id, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "id",
          severity: "error",
        })
      );
    });

    it("rejects missing version", () => {
      const { version, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "version",
          severity: "error",
        })
      );
    });

    it("rejects missing sep", () => {
      const { sep, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ field: "sep", severity: "error" })
      );
    });

    it("rejects missing parameters", () => {
      const { parameters, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "parameters",
          severity: "error",
        })
      );
    });

    it("rejects missing steps", () => {
      const { steps, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ field: "steps", severity: "error" })
      );
    });

    it("rejects missing safety", () => {
      const { safety, ...scenario } = validScenario;
      const result = validateScenario(scenario);
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ field: "safety", severity: "error" })
      );
    });
  });

  describe("negative cases - invalid formats", () => {
    it("rejects non-object input", () => {
      expect(validateScenario(null).valid).toBe(false);
      expect(validateScenario("string").valid).toBe(false);
      expect(validateScenario(123).valid).toBe(false);
      expect(validateScenario([]).valid).toBe(false);
    });

    it("rejects invalid schemaVersion", () => {
      const result = validateScenario({
        ...validScenario,
        schemaVersion: "2.0.0",
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "schemaVersion",
          message: expect.stringContaining("1.0.0"),
        })
      );
    });

    it("rejects invalid id patterns", () => {
      const invalid = [
        "scenario",
        "scenario.",
        "scenario.123",
        "SCENARIO.sep-1",
        "sep-1.scenario",
      ];
      for (const id of invalid) {
        const result = validateScenario({ ...validScenario, id });
        expect(result.valid).toBe(false);
        expect(result.diagnostics.some((d) => d.field === "id")).toBe(true);
      }
    });

    it("rejects invalid version patterns", () => {
      const invalid = ["1", "1.0", "1.0.0.0", "v1.0.0"];
      for (const version of invalid) {
        const result = validateScenario({ ...validScenario, version });
        expect(result.valid).toBe(false);
        expect(result.diagnostics.some((d) => d.field === "version")).toBe(
          true
        );
      }
    });

    it("rejects invalid sep patterns", () => {
      const invalid = ["SEP-1", "SEP-01", "SEP-00001", "sep-0001", "EP-0001"];
      for (const sep of invalid) {
        const result = validateScenario({ ...validScenario, sep });
        expect(result.valid).toBe(false);
        expect(result.diagnostics.some((d) => d.field === "sep")).toBe(true);
      }
    });

    it("rejects non-object parameters", () => {
      const result = validateScenario({
        ...validScenario,
        parameters: "not-an-object",
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "parameters",
          message: expect.stringContaining("object"),
        })
      );
    });

    it("rejects non-object safety", () => {
      const result = validateScenario({
        ...validScenario,
        safety: "not-an-object",
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field === "safety")).toBe(true);
    });

    it("rejects non-boolean safety flags", () => {
      const result = validateScenario({
        ...validScenario,
        safety: {
          ...validScenario.safety,
          allowPubnet: "true",
        },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field === "safety.allowPubnet"))
        .toBe(true);
    });

    it("rejects non-integer timeoutSeconds", () => {
      const result = validateScenario({
        ...validScenario,
        safety: {
          ...validScenario.safety,
          timeoutSeconds: 60.5,
        },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field === "safety.timeoutSeconds"))
        .toBe(true);
    });
  });

  describe("negative cases - boundary violations", () => {
    it("rejects timeoutSeconds < 1", () => {
      const result = validateScenario({
        ...validScenario,
        safety: { ...validScenario.safety, timeoutSeconds: 0 },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "safety.timeoutSeconds",
          message: expect.stringContaining("between 1 and 3600"),
        })
      );
    });

    it("rejects timeoutSeconds > 3600", () => {
      const result = validateScenario({
        ...validScenario,
        safety: { ...validScenario.safety, timeoutSeconds: 3601 },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "safety.timeoutSeconds",
          message: expect.stringContaining("between 1 and 3600"),
        })
      );
    });

    it("rejects empty steps array", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "steps",
          message: expect.stringContaining("at least one"),
        })
      );
    });
  });

  describe("negative cases - semantic validation", () => {
    it("rejects mutating pubnet scenarios", () => {
      const result = validateScenario({
        ...validScenario,
        safety: {
          allowPubnet: true,
          mutatesState: true,
          requiresSecrets: false,
          timeoutSeconds: 60,
        },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "safety",
          message: expect.stringContaining("policy review"),
          severity: "error",
        })
      );
    });

    it("allows mutating testnet scenarios", () => {
      const result = validateScenario({
        ...validScenario,
        safety: {
          allowPubnet: false,
          mutatesState: true,
          requiresSecrets: false,
          timeoutSeconds: 60,
        },
      });
      expect(result.valid).toBe(true);
    });

    it("allows non-mutating pubnet scenarios", () => {
      const result = validateScenario({
        ...validScenario,
        safety: {
          allowPubnet: true,
          mutatesState: false,
          requiresSecrets: false,
          timeoutSeconds: 60,
        },
      });
      expect(result.valid).toBe(true);
    });
  });

  describe("negative cases - step validation", () => {
    it("rejects non-array steps", () => {
      const result = validateScenario({
        ...validScenario,
        steps: { id: "fetch-toml", adapter: "http.get" },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "steps",
          message: expect.stringContaining("array"),
        })
      );
    });

    it("rejects duplicate step ids", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [
          { id: "fetch", adapter: "http.get" },
          { id: "fetch", adapter: "json.parse" },
        ],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          message: expect.stringContaining("Duplicate"),
          severity: "error",
        })
      );
    });

    it("rejects invalid step id patterns", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [{ id: "123-invalid", adapter: "http.get" }],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field.startsWith("steps")))
        .toBe(true);
    });

    it("rejects invalid step adapter patterns", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [{ id: "fetch", adapter: "HTTP.GET" }],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field.includes("adapter")))
        .toBe(true);
    });

    it("rejects missing step id", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [{ adapter: "http.get" }],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field.includes("id"))).toBe(
        true
      );
    });

    it("rejects missing step adapter", () => {
      const result = validateScenario({
        ...validScenario,
        steps: [{ id: "fetch" }],
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics.some((d) => d.field.includes("adapter"))).toBe(
        true
      );
    });
  });

  describe("negative cases - extensions validation", () => {
    it("rejects non-object extensions", () => {
      const result = validateScenario({
        ...validScenario,
        extensions: "not-an-object",
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "extensions",
          message: expect.stringContaining("object"),
        })
      );
    });

    it("rejects invalid extension keys", () => {
      const result = validateScenario({
        ...validScenario,
        extensions: { "invalid-key": "value" },
      });
      expect(result.valid).toBe(false);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          field: "extensions",
          message: expect.stringContaining("pattern"),
        })
      );
    });

    it("accepts valid extension keys", () => {
      const result = validateScenario({
        ...validScenario,
        extensions: {
          "custom.foo": "value",
          "org.example.metadata": "data",
        },
      });
      expect(result.valid).toBe(true);
    });
  });

  describe("diagnostics structure", () => {
    it("includes field, message, and severity for each diagnostic", () => {
      const result = validateScenario({
        ...validScenario,
        id: "invalid",
      });
      expect(result.diagnostics[0]).toMatchObject({
        field: expect.any(String),
        message: expect.any(String),
        severity: expect.stringMatching(/^(error|warning)$/),
      });
    });

    it("collects multiple errors in one pass", () => {
      const result = validateScenario({
        schemaVersion: "2.0.0",
        id: "invalid",
        version: "invalid",
        sep: "INVALID",
        parameters: "not-object",
        safety: "not-object",
        steps: "not-array",
      });
      expect(result.diagnostics.length).toBeGreaterThan(1);
      expect(result.valid).toBe(false);
    });
  });
});
