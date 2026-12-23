import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "./assertions.js";

describe("assertion engine", () => {
  it("evaluates paths, equality, existence, and regex matches", () => {
    const results = evaluateAssertions(
      {
        response: { status: 200, body: { stellar: "ok" } },
      },
      [
        {
          id: "status",
          path: "$.response.status",
          operator: "equals",
          expected: 200,
        },
        { id: "body", path: "$.response.body", operator: "exists" },
        {
          id: "network",
          path: "$.response.body.stellar",
          operator: "matches",
          expected: "^ok$",
        },
        { id: "missing", path: "$.response.nope", operator: "exists" },
      ],
    );
    expect(results.map((result) => result.passed)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("rejects invalid paths and non-string regex inputs", () => {
    expect(() =>
      evaluateAssertions({}, [
        { id: "bad", path: "response.status", operator: "exists" },
      ]),
    ).toThrow("path");
    expect(
      evaluateAssertions(
        { value: 4 },
        [
          { id: "bad", path: "$.value", operator: "matches", expected: "4" },
        ],
      )[0]?.passed,
    ).toBe(false);
  });

  it("enforces per-rule execution deadlines", () => {
    const assertions = [
      { id: "first", path: "$.value", operator: "exists" },
      { id: "second", path: "$.value", operator: "equals", expected: 42 },
      { id: "third", path: "$.value", operator: "matches", expected: "^42$" },
    ];

    const results = evaluateAssertions(
      { value: 42 },
      assertions,
      { timeoutMs: 10 }, // Very short deadline to force timeout
    );

    // At least some assertions should exceed the deadline
    const timedOut = results.filter(
      (r) => r.detail === "Assertion evaluation exceeded deadline.",
    );
    expect(timedOut.length).toBeGreaterThan(0);
  });

  it("completes within deadline when sufficient time remains", () => {
    const assertions = [
      { id: "first", path: "$.value", operator: "exists" },
      { id: "second", path: "$.value", operator: "equals", expected: 42 },
    ];

    const results = evaluateAssertions(
      { value: 42 },
      assertions,
      { timeoutMs: 5000 }, // Generous deadline
    );

    expect(results).toHaveLength(2);
    expect(results.map((r) => r.passed)).toEqual([true, true]);
    expect(
      results.some((r) => r.detail === "Assertion evaluation exceeded deadline."),
    ).toBe(false);
  });

  it("evaluates all assertions without deadline when not provided", () => {
    const assertions = [
      { id: "first", path: "$.value", operator: "exists" },
      { id: "second", path: "$.value", operator: "equals", expected: 42 },
    ];

    const results = evaluateAssertions({ value: 42 }, assertions);

    expect(results).toHaveLength(2);
    expect(results.map((r) => r.passed)).toEqual([true, true]);
  });

  it("fails fast on deadline boundary conditions", () => {
    const assertions = Array.from({ length: 100 }, (_, i) => ({
      id: `assertion_${i}`,
      path: "$.value",
      operator: "exists" as const,
    }));

    const results = evaluateAssertions(
      { value: 42 },
      assertions,
      { timeoutMs: 1 }, // 1ms deadline to force some timeouts
    );

    expect(results.length).toBe(assertions.length);
    const passed = results.filter((r) => r.passed).length;
    const timedOut = results.filter(
      (r) => r.detail === "Assertion evaluation exceeded deadline.",
    ).length;
    expect(passed + timedOut).toBe(assertions.length);
  });

  it("preserves evaluation result detail on deadline expiry", () => {
    const assertions = [
      { id: "test", path: "$.missing", operator: "exists" },
    ];

    const results = evaluateAssertions(
      {},
      assertions,
      { timeoutMs: 0 }, // Immediate deadline
    );

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result).toBeDefined();
    expect(result.assertionId).toBe("test");
    expect(result.detail).toBe("Assertion evaluation exceeded deadline.");
    expect(result.passed).toBe(false);
    expect(result.actual).toBeUndefined();
  });
});
