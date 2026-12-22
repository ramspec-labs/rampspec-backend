import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { JsonRunRepository, ReferenceRunExecutor, startApiServer } from "./server.js";

const ids = {
  organization: "organization_00000000-0000-4000-8000-000000000001",
  project: "project_00000000-0000-4000-8000-000000000002",
  suite: "suite_00000000-0000-4000-8000-000000000003",
  target: "target_00000000-0000-4000-8000-000000000004",
} as const;
const foreignOrganization = "organization_00000000-0000-4000-8000-000000000099";

const servers: Array<Awaited<ReturnType<typeof startApiServer>>["server"]> = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

async function startWithRun() {
  const directory = await mkdtemp(join(tmpdir(), "rampspec-api-"));
  directories.push(directory);
  const executor = new ReferenceRunExecutor(new JsonRunRepository(join(directory, "runs.json")), {
    allowedOrigins: ["https://anchor.example"],
    clock: () => new Date("2026-11-09T16:00:00.000Z"),
    fetcher: () => Promise.resolve(new Response(null, { status: 200 })),
  });
  const started = await startApiServer({ executor, port: 0 });
  servers.push(started.server);
  const created = await fetch(`${started.url}/v1/reference-runs`, {
    body: JSON.stringify({ projectId: ids.project, suiteId: ids.suite, suiteVersion: "1.0.0", targetId: ids.target, targetOrigin: "https://anchor.example" }),
    headers: { "Content-Type": "application/json", "Idempotency-Key": "reviewer-reference-run-finding-0001", "X-RampSpec-Organization": ids.organization },
    method: "POST",
  });
  const record = (await created.json()) as { report: { evidenceManifestHash: string; reportId: string }; run: { id: string } };
  return { record, url: started.url };
}

function get(url: string, organization: string | null = ids.organization) {
  return fetch(url, organization === null ? {} : { headers: { "X-RampSpec-Organization": organization } });
}

describe("reference run finding detail", () => {
  it("returns one finding with its report binding and nothing else", async () => {
    const { record, url } = await startWithRun();
    const response = await get(`${url}/v1/reference-runs/${record.run.id}/findings/sep-1-advertised`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      evidenceManifestHash: record.report.evidenceManifestHash,
      finding: { id: "sep-1-advertised", status: "warning" },
      generatedAt: "2026-11-09T16:00:00.000Z",
      reportId: record.report.reportId,
      runId: record.run.id,
    });
    expect(body).not.toHaveProperty("probe");
    expect(body).not.toHaveProperty("summary");
  });

  it("returns 404 for unknown findings, unknown runs, and other tenants alike", async () => {
    const { record, url } = await startWithRun();
    for (const response of [
      await get(`${url}/v1/reference-runs/${record.run.id}/findings/not-a-finding`),
      await get(`${url}/v1/reference-runs/run_00000000-0000-4000-8000-000000000001/findings/target-reachable`),
      await get(`${url}/v1/reference-runs/${record.run.id}/findings/target-reachable`, foreignOrganization),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ status: 404, title: "Finding not found" });
    }
  });

  it("rejects malformed and oversized finding IDs and missing tenant headers", async () => {
    const { record, url } = await startWithRun();
    const base = `${url}/v1/reference-runs/${record.run.id}/findings`;
    expect((await get(`${base}/${"a".repeat(129)}`)).status).toBe(400);
    expect((await get(`${base}/${"a".repeat(128)}`)).status).toBe(404);
    expect((await get(`${base}/%2Etarget`)).status).toBe(400);
    expect((await get(`${base}/%E0%A4%A`)).status).toBe(400);
    expect((await get(`${base}/target-reachable`, null)).status).toBe(400);
  });
});
