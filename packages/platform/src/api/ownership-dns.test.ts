import { describe, expect, it } from "vitest";

import { InMemoryOwnershipRepository, OwnershipService, type OwnershipAudit } from "./ownership.js";
import { InMemoryTargetRepository, TargetArchivedError, TargetService } from "./targets.js";
import type { TxtResolver } from "../targets/probe.js";

const organizationId = "organization_00000000-0000-4000-8000-000000000001";
const otherOrganizationId = "organization_00000000-0000-4000-8000-000000000003";
const projectId = "project_00000000-0000-4000-8000-000000000002";

async function setup(options: { readonly origin?: string; readonly resolver?: TxtResolver; readonly audit?: OwnershipAudit; readonly dnsTimeoutMs?: number } = {}) {
  let now = new Date("2026-09-12T18:00:00.000Z");
  const clock = () => now;
  const targets = new InMemoryTargetRepository();
  const targetService = new TargetService({ clock, repository: targets });
  const target = await targetService.create({ organizationId, projectId, name: "API", origin: options.origin ?? "https://anchor.example", stellarNetwork: "testnet", networkPassphrase: "Test SDF Network ; September 2015" });
  const records = new Map<string, string[][]>();
  const lookups: string[] = [];
  const resolver: TxtResolver = options.resolver ?? ((name) => {
    lookups.push(name);
    const found = records.get(name);
    return found ? Promise.resolve(found) : Promise.reject(Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" }));
  });
  const repository = new InMemoryOwnershipRepository();
  const service = new OwnershipService({
    ...(options.audit === undefined ? {} : { audit: options.audit }),
    ...(options.dnsTimeoutMs === undefined ? {} : { dnsTimeoutMs: options.dnsTimeoutMs }),
    clock,
    repository,
    targets,
    txtResolver: resolver,
  });
  return { lookups, records, repository, service, setNow: (value: string) => { now = new Date(value); }, target, targetService };
}

describe("DNS ownership verification", () => {
  it("verifies a dns_txt challenge from the TXT record at the target hostname", async () => {
    const actions: string[] = [];
    const { lookups, records, service, target } = await setup({ audit: { record: (input) => { actions.push(input.action); return Promise.resolve(); } } });
    const { challenge, token } = await service.create({ organizationId, targetId: target.id, method: "dns_txt" });
    records.set("_rampspec-challenge.anchor.example", [["unrelated"], [token.slice(0, 10), token.slice(10)]]);
    const verified = await service.verifyDns(organizationId, challenge.id);
    expect(verified.status).toBe("verified");
    expect(verified.evidenceHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(verified.evidenceHash).not.toContain(token);
    expect(lookups).toEqual(["_rampspec-challenge.anchor.example"]);
    expect(actions).toContain("target.ownership_challenge.verified");
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("not pending");
  });

  it("leaves the challenge pending when the record is missing, wrong, or the lookup fails", async () => {
    const { records, repository, service, target } = await setup();
    const { challenge, token } = await service.create({ organizationId, targetId: target.id, method: "dns_txt" });
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("DNS ownership record not found");
    records.set("_rampspec-challenge.anchor.example", [["rampverify_wrong"]]);
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("DNS ownership record not found");
    expect((await repository.get(challenge.organizationId, challenge.id))?.status).toBe("pending");
    records.set("_rampspec-challenge.anchor.example", [[token]]);
    expect((await service.verifyDns(organizationId, challenge.id)).status).toBe("verified");
  });

  it("bounds the lookup with a timeout and ignores oversized records", async () => {
    const slow = await setup({ dnsTimeoutMs: 10, resolver: () => new Promise<string[][]>(() => undefined) });
    const pending = await slow.service.create({ organizationId, targetId: slow.target.id, method: "dns_txt" });
    await expect(slow.service.verifyDns(organizationId, pending.challenge.id)).rejects.toThrow("timed out");

    const { records, service, target } = await setup();
    const { challenge, token } = await service.create({ organizationId, targetId: target.id, method: "dns_txt" });
    records.set("_rampspec-challenge.anchor.example", [[token, "x".repeat(1024)]]);
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("not found");
  });

  it("expires at exactly expiresAt even when the record is published", async () => {
    const { records, repository, service, setNow, target } = await setup();
    const { challenge, token } = await service.create({ organizationId, targetId: target.id, method: "dns_txt", ttlSeconds: 60 });
    records.set("_rampspec-challenge.anchor.example", [[token]]);
    setNow("2026-09-12T18:01:00.000Z");
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("expired");
    expect((await repository.get(challenge.organizationId, challenge.id))?.status).toBe("expired");
  });

  it("refuses well_known challenges, foreign tenants, IP origins, and unconfigured services", async () => {
    const { service, target } = await setup();
    const wellKnown = await service.create({ organizationId, targetId: target.id, method: "well_known" });
    await expect(service.verifyDns(organizationId, wellKnown.challenge.id)).rejects.toThrow("does not use DNS");
    await expect(service.verifyDns(otherOrganizationId, wellKnown.challenge.id)).rejects.toThrow("not found");

    const ip = await setup({ origin: "https://203.0.113.10" });
    const ipChallenge = await ip.service.create({ organizationId, targetId: ip.target.id, method: "dns_txt" });
    await expect(ip.service.verifyDns(organizationId, ipChallenge.challenge.id)).rejects.toThrow("no DNS hostname");

    const plain = new OwnershipService({ repository: new InMemoryOwnershipRepository() });
    await expect(plain.verifyDns(organizationId, wellKnown.challenge.id)).rejects.toThrow("not configured");
  });
});

describe("archived targets refuse ownership work", () => {
  it("refuses create, renew, and DNS verification while archived and accepts them after restore", async () => {
    const { records, service, target, targetService } = await setup();
    const { challenge, token } = await service.create({ organizationId, targetId: target.id, method: "dns_txt" });
    records.set("_rampspec-challenge.anchor.example", [[token]]);
    await targetService.archive(organizationId, target.id);
    await expect(service.create({ organizationId, targetId: target.id, method: "well_known" })).rejects.toBeInstanceOf(TargetArchivedError);
    await expect(service.renew(organizationId, challenge.id)).rejects.toThrow("archived");
    await expect(service.verifyDns(organizationId, challenge.id)).rejects.toThrow("archived");
    await targetService.restore(organizationId, target.id);
    expect((await service.verifyDns(organizationId, challenge.id)).status).toBe("verified");
  });

  it("refuses challenges for unknown targets when targets are configured", async () => {
    const { service } = await setup();
    await expect(service.create({ organizationId, targetId: "target_00000000-0000-4000-8000-000000000099", method: "dns_txt" })).rejects.toThrow("Target not found");
  });
});
