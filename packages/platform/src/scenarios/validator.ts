import type { ScenarioInput } from "./compiler.js";

export interface ValidationDiagnostic {
  readonly field: string;
  readonly message: string;
  readonly severity: "error" | "warning";
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly ValidationDiagnostic[];
}

/**
 * Validates a scenario against both schema and semantic constraints.
 * Does not throw; returns diagnostics for invalid inputs.
 */
export function validateScenario(input: unknown): ValidationResult {
  const diagnostics: ValidationDiagnostic[] = [];

  // Type check
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    diagnostics.push({
      field: "root",
      message: "Scenario must be a JSON object.",
      severity: "error",
    });
    return { valid: false, diagnostics };
  }

  const record = input as Record<string, unknown>;

  // Required fields
  const requiredFields = [
    "schemaVersion",
    "id",
    "version",
    "sep",
    "parameters",
    "steps",
    "safety",
  ] as const;

  for (const field of requiredFields) {
    if (!(field in record)) {
      diagnostics.push({
        field,
        message: `${field} is required.`,
        severity: "error",
      });
    }
  }

  // If critical fields are missing, return early
  if (
    diagnostics.some(
      (d) =>
        d.severity === "error" &&
        ["id", "version", "sep", "safety", "steps"].includes(d.field),
    )
  ) {
    return { valid: false, diagnostics };
  }

  // Schema validation
  if (typeof record.schemaVersion !== "string") {
    diagnostics.push({
      field: "schemaVersion",
      message: "schemaVersion must be a string.",
      severity: "error",
    });
  } else if (record.schemaVersion !== "1.0.0") {
    diagnostics.push({
      field: "schemaVersion",
      message: "schemaVersion must be '1.0.0'.",
      severity: "error",
    });
  }

  // ID validation
  if (typeof record.id !== "string") {
    diagnostics.push({
      field: "id",
      message: "id must be a string.",
      severity: "error",
    });
  } else if (!/^scenario\.[a-z0-9.-]+$/u.test(record.id)) {
    diagnostics.push({
      field: "id",
      message: "id must match pattern 'scenario.[a-z0-9.-]+'.",
      severity: "error",
    });
  }

  // Version validation
  if (typeof record.version !== "string") {
    diagnostics.push({
      field: "version",
      message: "version must be a string.",
      severity: "error",
    });
  } else if (!/^\d+\.\d+\.\d+$/u.test(record.version)) {
    diagnostics.push({
      field: "version",
      message: "version must match semantic versioning pattern (e.g., 1.0.0).",
      severity: "error",
    });
  }

  // SEP validation
  if (typeof record.sep !== "string") {
    diagnostics.push({
      field: "sep",
      message: "sep must be a string.",
      severity: "error",
    });
  } else if (!/^SEP-\d{4}$/u.test(record.sep)) {
    diagnostics.push({
      field: "sep",
      message: "sep must match pattern 'SEP-XXXX' (e.g., SEP-0001).",
      severity: "error",
    });
  }

  // Parameters validation
  if (typeof record.parameters !== "object" || record.parameters === null || Array.isArray(record.parameters)) {
    diagnostics.push({
      field: "parameters",
      message: "parameters must be an object.",
      severity: "error",
    });
  }

  // Safety validation
  if (typeof record.safety !== "object" || record.safety === null || Array.isArray(record.safety)) {
    diagnostics.push({
      field: "safety",
      message: "safety must be an object.",
      severity: "error",
    });
  } else {
    const safety = record.safety as Record<string, unknown>;
    const safetyFields = ["allowPubnet", "mutatesState", "requiresSecrets", "timeoutSeconds"] as const;

    for (const field of safetyFields) {
      if (!(field in safety)) {
        diagnostics.push({
          field: `safety.${field}`,
          message: `safety.${field} is required.`,
          severity: "error",
        });
      }
    }

    if (typeof safety.allowPubnet !== "boolean") {
      diagnostics.push({
        field: "safety.allowPubnet",
        message: "safety.allowPubnet must be a boolean.",
        severity: "error",
      });
    }

    if (typeof safety.mutatesState !== "boolean") {
      diagnostics.push({
        field: "safety.mutatesState",
        message: "safety.mutatesState must be a boolean.",
        severity: "error",
      });
    }

    if (typeof safety.requiresSecrets !== "boolean") {
      diagnostics.push({
        field: "safety.requiresSecrets",
        message: "safety.requiresSecrets must be a boolean.",
        severity: "error",
      });
    }

    if (typeof safety.timeoutSeconds !== "number" || !Number.isInteger(safety.timeoutSeconds)) {
      diagnostics.push({
        field: "safety.timeoutSeconds",
        message: "safety.timeoutSeconds must be an integer.",
        severity: "error",
      });
    } else if (safety.timeoutSeconds < 1 || safety.timeoutSeconds > 3600) {
      diagnostics.push({
        field: "safety.timeoutSeconds",
        message: "safety.timeoutSeconds must be between 1 and 3600.",
        severity: "error",
      });
    }

    // Semantic validation: mutating pubnet scenarios
    if (
      safety.mutatesState === true &&
      safety.allowPubnet === true
    ) {
      diagnostics.push({
        field: "safety",
        message: "Mutating pubnet scenarios require an explicit policy review.",
        severity: "error",
      });
    }
  }

  // Steps validation
  if (!Array.isArray(record.steps)) {
    diagnostics.push({
      field: "steps",
      message: "steps must be an array.",
      severity: "error",
    });
  } else {
    if (record.steps.length === 0) {
      diagnostics.push({
        field: "steps",
        message: "steps must contain at least one step.",
        severity: "error",
      });
    }

    const stepIds = new Set<string>();
    record.steps.forEach((step, index) => {
      const prefix = `steps[${index}]`;

      if (typeof step !== "object" || step === null || Array.isArray(step)) {
        diagnostics.push({
          field: prefix,
          message: "Each step must be an object.",
          severity: "error",
        });
        return;
      }

      const stepRecord = step as Record<string, unknown>;

      if (!("id" in stepRecord)) {
        diagnostics.push({
          field: `${prefix}.id`,
          message: "step id is required.",
          severity: "error",
        });
      } else if (typeof stepRecord.id !== "string") {
        diagnostics.push({
          field: `${prefix}.id`,
          message: "step id must be a string.",
          severity: "error",
        });
      } else if (!/^[a-z][a-z0-9-]+$/u.test(stepRecord.id as string)) {
        diagnostics.push({
          field: `${prefix}.id`,
          message: "step id must match pattern '[a-z][a-z0-9-]+'.",
          severity: "error",
        });
      } else if (stepIds.has(stepRecord.id as string)) {
        diagnostics.push({
          field: `${prefix}.id`,
          message: `Duplicate step id: '${stepRecord.id}'.`,
          severity: "error",
        });
      } else {
        stepIds.add(stepRecord.id as string);
      }

      if (!("adapter" in stepRecord)) {
        diagnostics.push({
          field: `${prefix}.adapter`,
          message: "step adapter is required.",
          severity: "error",
        });
      } else if (typeof stepRecord.adapter !== "string") {
        diagnostics.push({
          field: `${prefix}.adapter`,
          message: "step adapter must be a string.",
          severity: "error",
        });
      } else if (!/^[a-z][a-z0-9.-]+$/u.test(stepRecord.adapter as string)) {
        diagnostics.push({
          field: `${prefix}.adapter`,
          message: "step adapter must match pattern '[a-z][a-z0-9.-]+'.",
          severity: "error",
        });
      }
    });
  }

  // Extensions validation (optional)
  if ("extensions" in record) {
    if (typeof record.extensions !== "object" || record.extensions === null || Array.isArray(record.extensions)) {
      diagnostics.push({
        field: "extensions",
        message: "extensions must be an object.",
        severity: "error",
      });
    } else {
      const extensions = record.extensions as Record<string, unknown>;
      for (const [key] of Object.entries(extensions)) {
        if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9.-]*$/u.test(key)) {
          diagnostics.push({
            field: "extensions",
            message: `Extension key '${key}' must match pattern '[a-z][a-z0-9-]*.[a-z][a-z0-9.-]*'.`,
            severity: "error",
          });
        }
      }
    }
  }

  const hasErrors = diagnostics.some((d) => d.severity === "error");
  return {
    valid: !hasErrors,
    diagnostics,
  };
}
