import { createHash } from "node:crypto";

export interface ScenarioInput {
  readonly id: string;
  readonly version: string;
  readonly sep: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly safety: {
    readonly allowPubnet: boolean;
    readonly mutatesState: boolean;
    readonly requiresSecrets: boolean;
    readonly timeoutSeconds: number;
  };
  readonly steps: readonly {
    readonly id: string;
    readonly adapter: string;
  }[];
}

export interface CompiledScenario {
  readonly id: string;
  readonly timeoutSeconds: number;
  readonly steps: readonly {
    readonly adapter: string;
    readonly id: string;
    readonly ordinal: number;
  }[];
  readonly requiresSecrets: boolean;
}

export function computeScenarioDigest(input: ScenarioInput): string {
  const normalized = JSON.stringify(input, Object.keys(input).sort());
  return createHash("sha256").update(normalized).digest("hex");
}

export function compileScenario(input: ScenarioInput): CompiledScenario {
  if (
    !/^scenario\.[a-z0-9.-]+$/u.test(input.id) ||
    !/^\d+\.\d+\.\d+$/u.test(input.version)
  )
    throw new Error("Invalid scenario identity.");
  if (!/^SEP-\d{4}$/u.test(input.sep))
    throw new Error("Invalid scenario SEP.");
  if (
    !Number.isInteger(input.safety.timeoutSeconds) ||
    input.safety.timeoutSeconds < 1 ||
    input.safety.timeoutSeconds > 3600
  )
    throw new Error("Invalid scenario timeout.");
  if (input.safety.mutatesState && input.safety.allowPubnet)
    throw new Error(
      "Mutating pubnet scenarios require an explicit policy review."
    );
  if (!input.steps.length) throw new Error("Scenario must contain steps.");

  const ids = new Set<string>();
  const steps = input.steps.map((step, ordinal) => {
    if (
      !/^[a-z][a-z0-9-]+$/u.test(step.id) ||
      !/^[a-z][a-z0-9.-]+$/u.test(step.adapter) ||
      ids.has(step.id)
    )
      throw new Error("Invalid or duplicate scenario step.");
    ids.add(step.id);
    return Object.freeze({
      adapter: step.adapter,
      id: step.id,
      ordinal,
    });
  });

  return Object.freeze({
    id: input.id,
    requiresSecrets: input.safety.requiresSecrets,
    steps,
    timeoutSeconds: input.safety.timeoutSeconds,
  });
}
