export type CheckRun = {
  readonly annotations: number;
  readonly conclusion: "success" | "failure" | "neutral";
  readonly reportUrl: string;
  readonly suiteId: string;
};

export type StaleCheckRun = {
  readonly checkRunId: number;
  readonly externalId: string;
  readonly runId: string;
  readonly suiteId: string;
};

export function createCheckRun(
  suiteId: string,
  passed: boolean,
  reportUrl: string,
  annotations: number,
): CheckRun {
  return {
    annotations,
    conclusion: passed ? "success" : "failure",
    reportUrl,
    suiteId,
  };
}

export function computeCheckRunKey(runId: string, suiteId: string): string {
  if (!runId || !suiteId) {
    throw new Error("runId and suiteId are required to compute check key.");
  }
  return `rampspec:run:${runId}:suite:${suiteId}`;
}

export function identifyStaleCheckRuns(
  currentRunId: string,
  suiteId: string,
  staleCheckRuns: readonly StaleCheckRun[],
): readonly StaleCheckRun[] {
  if (!currentRunId || !suiteId) {
    throw new Error("currentRunId and suiteId are required to identify stale check runs.");
  }

  if (!Array.isArray(staleCheckRuns)) {
    throw new Error("staleCheckRuns must be an array.");
  }

  // Filter to only checks from the same suite but different run IDs
  return staleCheckRuns.filter(
    (check) => check.suiteId === suiteId && check.runId !== currentRunId,
  );
}
