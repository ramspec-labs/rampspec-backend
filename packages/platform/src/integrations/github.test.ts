import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { createCheckRun, identifyStaleCheckRuns } from "./checks.js";
import { publishGitHubCheck, supersedeGitHubCheck, verifyGithubSignature } from "./github.js";

describe("GitHub integrations", () => {
  it("verifies signed GitHub payloads", () => {
    const body = "{}";
    const sig = `sha256=${createHmac("sha256", "s").update(body).digest("hex")}`;
    expect(verifyGithubSignature(body, sig, "s")).toBe(true);
    expect(verifyGithubSignature(body, sig, "wrong")).toBe(false);
  });

  it("publishes checks successfully with idempotent key", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: 201 }));
    const check = createCheckRun("suite-123", true, "https://example.com/reports/1", 0);

    const result = await publishGitHubCheck("rampspec-labs/rampspec-backend", "run-456", check, {
      fetcher,
      token: "ghs_test_token",
    });

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.checkKey).toBe("rampspec:run:run-456:suite:suite-123");
    expect(fetcher).toHaveBeenCalledTimes(1);

    const callInit = fetcher.mock.calls[0]?.[1] as RequestInit | undefined;
    const bodyStr = typeof callInit?.body === "string" ? callInit.body : "{}";
    const callBody = JSON.parse(bodyStr) as { conclusion: string; external_id: string };
    expect(callBody.external_id).toBe("rampspec:run:run-456:suite:suite-123");
    expect(callBody.conclusion).toBe("success");
  });

  it("retries on transient 5xx errors with bounded exponential backoff", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("Internal Server Error", { status: 500 }))
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const check = createCheckRun("suite-123", false, "https://example.com/reports/2", 1);
    const result = await publishGitHubCheck("rampspec-labs/rampspec-backend", "run-789", check, {
      backoffFactor: 2,
      fetcher,
      initialDelayMs: 50,
      maxAttempts: 3,
      sleep,
      token: "ghs_test_token",
    });

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 50);
    expect(sleep).toHaveBeenNthCalledWith(2, 100);
  });

  it("respects Retry-After header on 429 responses", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Too Many Requests", {
          headers: { "retry-after": "3" },
          status: 429,
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 201 }));

    const check = createCheckRun("suite-123", true, "https://example.com/reports/3", 0);
    const result = await publishGitHubCheck("rampspec-labs/rampspec-backend", "run-999", check, {
      fetcher,
      maxAttempts: 2,
      sleep,
      token: "ghs_test_token",
    });

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it("does not retry permanent 401/403/404/422 errors", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi.fn().mockResolvedValue(new Response("Unauthorized", { status: 401 }));

    const check = createCheckRun("suite-123", true, "https://example.com/reports/4", 0);
    const result = await publishGitHubCheck("rampspec-labs/rampspec-backend", "run-111", check, {
      fetcher,
      maxAttempts: 3,
      sleep,
      token: "ghs_test_token",
    });

    expect(result.delivered).toBe(false);
    expect(result.attempts).toBe(1);
    expect(result.status).toBe(401);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("handles exhausted retries gracefully", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fetcher = vi.fn().mockResolvedValue(new Response("Gateway Timeout", { status: 504 }));

    const check = createCheckRun("suite-123", true, "https://example.com/reports/5", 0);
    const result = await publishGitHubCheck("rampspec-labs/rampspec-backend", "run-222", check, {
      fetcher,
      maxAttempts: 2,
      sleep,
      token: "ghs_test_token",
    });

    expect(result.delivered).toBe(false);
    expect(result.attempts).toBe(2);
    expect(result.status).toBe(504);
  });

  describe("supersedeGitHubCheck", () => {
    it("supersedes stale check runs successfully", async () => {
      const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
      const result = await supersedeGitHubCheck("rampspec-labs/rampspec-backend", 12345, {
        fetcher,
        token: "ghs_test_token",
      });

      expect(result.delivered).toBe(true);
      expect(result.attempts).toBe(1);
      expect(result.checkRunId).toBe(12345);
      expect(result.status).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(1);

      const callUrl = fetcher.mock.calls[0]?.[0] as URL | undefined;
      expect(callUrl?.toString()).toContain("/check-runs/12345");

      const callInit = fetcher.mock.calls[0]?.[1] as RequestInit | undefined;
      expect(callInit?.method).toBe("PATCH");
      const bodyStr = typeof callInit?.body === "string" ? callInit.body : "{}";
      const callBody = JSON.parse(bodyStr) as { conclusion: string; status: string };
      expect(callBody.conclusion).toBe("skipped");
      expect(callBody.status).toBe("completed");
    });

    it("retries transient errors when superseding", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }))
        .mockResolvedValueOnce(new Response("{}", { status: 200 }));

      const result = await supersedeGitHubCheck("rampspec-labs/rampspec-backend", 54321, {
        fetcher,
        initialDelayMs: 100,
        maxAttempts: 2,
        sleep,
        token: "ghs_test_token",
      });

      expect(result.delivered).toBe(true);
      expect(result.attempts).toBe(2);
      expect(sleep).toHaveBeenCalledWith(100);
    });

    it("does not retry permanent errors when superseding", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const fetcher = vi
        .fn()
        .mockResolvedValue(new Response("Not Found", { status: 404 }));

      const result = await supersedeGitHubCheck("rampspec-labs/rampspec-backend", 99999, {
        fetcher,
        maxAttempts: 3,
        sleep,
        token: "ghs_test_token",
      });

      expect(result.delivered).toBe(false);
      expect(result.attempts).toBe(1);
      expect(result.status).toBe(404);
      expect(sleep).not.toHaveBeenCalled();
    });

    it("throws on invalid checkRunId", () => {
      expect(() => {
        supersedeGitHubCheck("rampspec-labs/rampspec-backend", 0, {
          token: "ghs_test_token",
        });
      }).toThrow("checkRunId must be a positive integer");

      expect(() => {
        supersedeGitHubCheck("rampspec-labs/rampspec-backend", -5, {
          token: "ghs_test_token",
        });
      }).toThrow("checkRunId must be a positive integer");

      expect(() => {
        supersedeGitHubCheck("rampspec-labs/rampspec-backend", 1.5, {
          token: "ghs_test_token",
        });
      }).toThrow("checkRunId must be a positive integer");
    });

    it("respects Retry-After header when superseding", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          new Response("Too Many Requests", {
            headers: { "retry-after": "2" },
            status: 429,
          }),
        )
        .mockResolvedValueOnce(new Response("{}", { status: 200 }));

      const result = await supersedeGitHubCheck("rampspec-labs/rampspec-backend", 11111, {
        fetcher,
        maxAttempts: 2,
        sleep,
        token: "ghs_test_token",
      });

      expect(result.delivered).toBe(true);
      expect(sleep).toHaveBeenCalledWith(2000);
    });

    it("handles exhausted retries when superseding", async () => {
      const sleep = vi.fn().mockResolvedValue(undefined);
      const fetcher = vi.fn().mockResolvedValue(new Response("Server Error", { status: 500 }));

      const result = await supersedeGitHubCheck("rampspec-labs/rampspec-backend", 22222, {
        fetcher,
        maxAttempts: 2,
        sleep,
        token: "ghs_test_token",
      });

      expect(result.delivered).toBe(false);
      expect(result.attempts).toBe(2);
      expect(result.status).toBe(500);
    });
  });

  describe("identifyStaleCheckRuns", () => {
    it("identifies stale check runs for the same suite", () => {
      const staleRuns = [
        { checkRunId: 1, externalId: "ext-1", runId: "run-1", suiteId: "suite-123" },
        { checkRunId: 2, externalId: "ext-2", runId: "run-2", suiteId: "suite-123" },
        { checkRunId: 3, externalId: "ext-3", runId: "run-3", suiteId: "suite-456" },
      ];

      const result = identifyStaleCheckRuns("run-new", "suite-123", staleRuns);

      expect(result).toHaveLength(2);
      expect(result[0]?.runId).toBe("run-1");
      expect(result[1]?.runId).toBe("run-2");
    });

    it("excludes current run from stale list", () => {
      const staleRuns = [
        { checkRunId: 1, externalId: "ext-1", runId: "run-1", suiteId: "suite-123" },
        { checkRunId: 2, externalId: "ext-2", runId: "run-2", suiteId: "suite-123" },
      ];

      const result = identifyStaleCheckRuns("run-1", "suite-123", staleRuns);

      expect(result).toHaveLength(1);
      expect(result[0]?.runId).toBe("run-2");
    });

    it("returns empty array when no stale runs match", () => {
      const staleRuns = [
        { checkRunId: 1, externalId: "ext-1", runId: "run-1", suiteId: "suite-456" },
      ];

      const result = identifyStaleCheckRuns("run-new", "suite-123", staleRuns);

      expect(result).toHaveLength(0);
    });

    it("throws on missing currentRunId", () => {
      expect(() => {
        identifyStaleCheckRuns("", "suite-123", []);
      }).toThrow("currentRunId and suiteId are required");
    });

    it("throws on missing suiteId", () => {
      expect(() => {
        identifyStaleCheckRuns("run-1", "", []);
      }).toThrow("currentRunId and suiteId are required");
    });

    it("throws on non-array staleCheckRuns", () => {
      expect(() => {
        identifyStaleCheckRuns("run-1", "suite-123", null as unknown as readonly never[]);
      }).toThrow("staleCheckRuns must be an array");
    });

    it("handles empty array of stale runs", () => {
      const result = identifyStaleCheckRuns("run-new", "suite-123", []);
      expect(result).toHaveLength(0);
    });

    it("filters multiple suites correctly", () => {
      const staleRuns = [
        { checkRunId: 1, externalId: "ext-1", runId: "run-1", suiteId: "suite-123" },
        { checkRunId: 2, externalId: "ext-2", runId: "run-2", suiteId: "suite-123" },
        { checkRunId: 3, externalId: "ext-3", runId: "run-3", suiteId: "suite-456" },
        { checkRunId: 4, externalId: "ext-4", runId: "run-4", suiteId: "suite-789" },
      ];

      const result = identifyStaleCheckRuns("run-new", "suite-123", staleRuns);

      expect(result).toHaveLength(2);
      expect(result.every((r) => r.suiteId === "suite-123")).toBe(true);
      expect(result.every((r) => r.runId !== "run-new")).toBe(true);
    });
  });
});
