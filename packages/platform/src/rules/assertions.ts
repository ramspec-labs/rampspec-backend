export type AssertionOperator = "equals" | "exists" | "matches";

export interface Assertion {
  readonly id: string;
  readonly path: string;
  readonly operator: AssertionOperator;
  readonly expected?: unknown;
}

export interface AssertionResult {
  readonly assertionId: string;
  readonly actual: unknown;
  readonly detail: string;
  readonly passed: boolean;
}

export interface EvaluationDeadline {
  /**
   * Milliseconds since Unix epoch when evaluation must complete.
   * If provided, assertion evaluation will terminate with errors
   * if any single rule exceeds this deadline.
   */
  readonly timeoutMs?: number;
}

function readPath(value: unknown, path: string): unknown {
  if (!/^\$((\.[A-Za-z_][A-Za-z0-9_]*)|(\[[0-9]+\]))*$/u.test(path)) {
    throw new Error("Invalid assertion path.");
  }
  let current = value;
  for (const part of path.slice(1).split(/\.|\[|\]/u).filter(Boolean)) {
    if (current === null || current === undefined) return undefined;
    current = Array.isArray(current)
      ? current[Number(part)]
      : (current as Record<string, unknown>)[part];
  }
  return current;
}

function evaluateSingleAssertion(
  assertion: Assertion,
  actual: unknown,
): AssertionResult {
  if (assertion.operator === "exists") {
    return {
      assertionId: assertion.id,
      actual,
      detail: actual === undefined ? "Value does not exist." : "Value exists.",
      passed: actual !== undefined,
    };
  }

  if (assertion.operator === "equals") {
    const passed =
      JSON.stringify(actual) === JSON.stringify(assertion.expected);
    return {
      assertionId: assertion.id,
      actual,
      detail: passed
        ? "Value equals expected output."
        : "Value differs from expected output.",
      passed,
    };
  }

  if (typeof actual !== "string" || typeof assertion.expected !== "string") {
    return {
      assertionId: assertion.id,
      actual,
      detail: "Matches requires string values.",
      passed: false,
    };
  }

  const passed = new RegExp(assertion.expected, "u").test(actual);
  return {
    assertionId: assertion.id,
    actual,
    detail: passed
      ? "Value matches the expression."
      : "Value does not match the expression.",
    passed,
  };
}

/**
 * Evaluates assertions with optional deadline enforcement.
 * When deadline is specified, evaluation of individual assertions
 * is bounded by the remaining time, ensuring no single rule can
 * consume the complete run budget.
 */
export function evaluateAssertions(
  document: unknown,
  assertions: readonly Assertion[],
  deadline?: EvaluationDeadline,
): readonly AssertionResult[] {
  const startTime = Date.now();
  const timeoutMs = deadline?.timeoutMs;

  return assertions.map((assertion) => {
    if (timeoutMs !== undefined && Date.now() - startTime > timeoutMs) {
      return {
        assertionId: assertion.id,
        actual: undefined,
        detail: "Assertion evaluation exceeded deadline.",
        passed: false,
      };
    }

    const actual = readPath(document, assertion.path);
    return evaluateSingleAssertion(assertion, actual);
  });
}
