import { createHash, randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";

import { createId, parseId, type OpaqueId } from "../../../domain/src/index.js";
import { RateLimiter } from "../security/rate-limit.js";
import { lookupOwnershipTxtRecords, type TxtResolver } from "../targets/probe.js";
import { assertTargetAcceptsWork, type Target, type TargetRepository } from "./targets.js";

/** Default resend budget: renewals per organization, target, and method. */
export const OWNERSHIP_RESEND_LIMIT = 5;
/** Default resend window in milliseconds (one hour). */
export const OWNERSHIP_RESEND_WINDOW_MS = 3_600_000;

export class OwnershipResendRateLimitedError extends Error {
  readonly code = "rate_limit_exceeded";
  readonly status = 429;

  constructor(readonly retryAfterSeconds: number) {
    super("Ownership challenge resend rate limit exceeded.");
    this.name = "OwnershipResendRateLimitedError";
  }
}

export type ChallengeMethod = "dns_txt" | "well_known";
export type ChallengeStatus = "expired" | "pending" | "revoked" | "verified";

export interface OwnershipChallenge {
  readonly createdAt: string;
  readonly evidenceHash: string | null;
  readonly expiresAt: string;
  readonly id: OpaqueId<"verification">;
  readonly method: ChallengeMethod;
  readonly organizationId: OpaqueId<"organization">;
  readonly status: ChallengeStatus;
  readonly targetId: OpaqueId<"target">;
  readonly tokenHash: string;
  readonly verifiedAt: string | null;
}

export interface OwnershipRepository {
  insert(challenge: OwnershipChallenge): Promise<void>;
  get(organizationId: OpaqueId<"organization">, id: OpaqueId<"verification">): Promise<OwnershipChallenge | undefined>;
  update(challenge: OwnershipChallenge): Promise<void>;
  list(organizationId: OpaqueId<"organization">, targetId: OpaqueId<"target">): Promise<readonly OwnershipChallenge[]>;
  /**
   * Runs `work` atomically with respect to other transactions: the read,
   * terminal-state transition, and write of one verification are never
   * interleaved with another transaction on the same challenge. If `work`
   * throws, none of its repository effects are committed.
   */
  transact<T>(work: (repository: OwnershipRepository) => Promise<T>): Promise<T>;
}

export interface OwnershipAudit { record(input: { readonly action: string; readonly organizationId: string; readonly targetId: string; readonly targetType: string }): Promise<void>; }

function digest(token: string): string { return createHash("sha256").update(token, "utf8").digest("hex"); }

function assertTtlSeconds(ttlSeconds: number | undefined): number {
  const ttl = ttlSeconds ?? 900;
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 86_400) throw new Error("Challenge TTL must be between 60 and 86400 seconds.");
  return ttl;
}

export class OwnershipService {
  private readonly audit: OwnershipAudit | undefined;
  private readonly clock: () => Date;
  private readonly repository: OwnershipRepository;
  private readonly resendLimiter: RateLimiter;
  private readonly targets: Pick<TargetRepository, "get"> | undefined;
  private readonly txtResolver: TxtResolver;
  private readonly dnsTimeoutMs: number | undefined;
  /**
   * When `targets` is supplied, challenges are only issued, renewed, or
   * verified for existing targets that accept work (not archived), and DNS
   * verification becomes available.
   */
  constructor(options: { readonly audit?: OwnershipAudit; readonly clock?: () => Date; readonly dnsTimeoutMs?: number; readonly repository: OwnershipRepository; readonly resendLimiter?: RateLimiter; readonly targets?: Pick<TargetRepository, "get">; readonly txtResolver?: TxtResolver }) {
    this.audit = options.audit;
    this.targets = options.targets;
    this.txtResolver = options.txtResolver ?? resolveTxt;
    this.dnsTimeoutMs = options.dnsTimeoutMs;
    this.clock = options.clock ?? (() => new Date());
    this.repository = options.repository;
    this.resendLimiter = options.resendLimiter ?? new RateLimiter({ clock: () => this.clock().getTime(), limit: OWNERSHIP_RESEND_LIMIT, windowMs: OWNERSHIP_RESEND_WINDOW_MS });
  }

  async create(input: { readonly organizationId: string; readonly targetId: string; readonly method: ChallengeMethod; readonly ttlSeconds?: number }): Promise<{ readonly challenge: OwnershipChallenge; readonly token: string }> {
    const organizationId = parseId("organization", input.organizationId);
    const targetId = parseId("target", input.targetId);
    const ttlSeconds = assertTtlSeconds(input.ttlSeconds);
    await this.activeTarget(organizationId, targetId);
    const now = this.clock();
    const token = `rampverify_${randomBytes(24).toString("base64url")}`;
    const challenge: OwnershipChallenge = Object.freeze({ createdAt: now.toISOString(), evidenceHash: null, expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(), id: createId("verification"), method: input.method, organizationId, status: "pending", targetId, tokenHash: digest(token), verifiedAt: null });
    await this.repository.insert(challenge);
    await this.audit?.record({ action: "target.ownership_challenge.created", organizationId, targetId: challenge.id, targetType: "verification" });
    return { challenge, token };
  }

  async verify(organizationId: string, id: string, token: string, evidence?: string): Promise<OwnershipChallenge> {
    const organization = parseId("organization", organizationId);
    const challengeId = parseId("verification", id);
    // The expiry check and the terminal-state transition commit together, so
    // two concurrent proofs cannot both succeed and a proof presented at
    // exactly expiresAt is expired: the lifetime is exclusive.
    return this.repository.transact(async (repository) => {
      const challenge = await repository.get(organization, challengeId);
      if (!challenge) throw new Error("Ownership challenge not found.");
      if (challenge.status !== "pending") throw new Error("Ownership challenge is not pending.");
      if (this.clock().getTime() >= Date.parse(challenge.expiresAt)) {
        const expired = Object.freeze({ ...challenge, status: "expired" as const });
        await repository.update(expired);
        throw new Error("Ownership challenge has expired.");
      }
      if (!token || digest(token) !== challenge.tokenHash) throw new Error("Invalid ownership proof.");
      const verifiedAt = this.clock().toISOString();
      const verified = Object.freeze({ ...challenge, evidenceHash: evidence ? digest(evidence) : null, status: "verified" as const, verifiedAt });
      await repository.update(verified);
      await this.audit?.record({ action: "target.ownership_challenge.verified", organizationId, targetId: challenge.id, targetType: "verification" });
      return verified;
    });
  }

  /**
   * Issues a fresh challenge for the same target and method and moves the
   * previous challenge to a terminal state: `revoked` while it is still
   * current, `expired` once its lifetime has lapsed. The previous token is
   * never usable again, and renewing a verified or revoked challenge is
   * refused, so renewal can never revive expired proof material.
   *
   * Renewal resends proof material, so it is rate limited per organization,
   * target, and method. Only a successful renewal spends quota: missing,
   * foreign, verified, revoked, and rejected requests leave it untouched. An
   * over-limit request changes no state, is audited, and fails with
   * {@link OwnershipResendRateLimitedError}.
   */
  async renew(organizationId: string, id: string, options?: { readonly ttlSeconds?: number }): Promise<{ readonly challenge: OwnershipChallenge; readonly previous: OwnershipChallenge; readonly token: string }> {
    const organization = parseId("organization", organizationId);
    const challengeId = parseId("verification", id);
    const ttlSeconds = assertTtlSeconds(options?.ttlSeconds);
    return this.repository.transact(async (repository) => {
      const existing = await repository.get(organization, challengeId);
      if (!existing) throw new Error("Ownership challenge not found.");
      if (existing.status === "verified") throw new Error("Ownership challenge is already verified.");
      if (existing.status === "revoked") throw new Error("Ownership challenge is revoked.");
      await this.activeTarget(existing.organizationId, existing.targetId);
      const resendKey = `${existing.organizationId}:${existing.targetId}:${existing.method}`;
      const decision = this.resendLimiter.peek(resendKey);
      if (!decision.allowed) {
        await this.audit?.record({ action: "target.ownership_challenge.resend_rate_limited", organizationId, targetId: existing.id, targetType: "verification" });
        throw new OwnershipResendRateLimitedError(decision.retryAfterSeconds);
      }
      const now = this.clock();
      const terminalStatus = existing.status === "pending"
        ? (now.getTime() >= Date.parse(existing.expiresAt) ? "expired" as const : "revoked" as const)
        : existing.status;
      const previous = terminalStatus === existing.status ? existing : Object.freeze({ ...existing, status: terminalStatus });
      if (previous !== existing) await repository.update(previous);
      const token = `rampverify_${randomBytes(24).toString("base64url")}`;
      const challenge: OwnershipChallenge = Object.freeze({ createdAt: now.toISOString(), evidenceHash: null, expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString(), id: createId("verification"), method: existing.method, organizationId: existing.organizationId, status: "pending", targetId: existing.targetId, tokenHash: digest(token), verifiedAt: null });
      await repository.insert(challenge);
      this.resendLimiter.consume(resendKey);
      await this.audit?.record({ action: "target.ownership_challenge.renewed", organizationId, targetId: existing.id, targetType: "verification" });
      await this.audit?.record({ action: "target.ownership_challenge.created", organizationId, targetId: challenge.id, targetType: "verification" });
      return { challenge, previous, token };
    });
  }

  /**
   * Verifies a `dns_txt` challenge by resolving the TXT records at
   * `_rampspec-challenge.<target hostname>` and matching one record value
   * against the challenge token. The lookup runs before the transaction and
   * is bounded; the expiry check and terminal transition then commit
   * together exactly as in {@link verify}. A missing record, a lookup error,
   * or a timeout changes no state. The evidence hash commits to the record
   * name and matched value; the token itself is never stored.
   */
  async verifyDns(organizationId: string, id: string): Promise<OwnershipChallenge> {
    const organization = parseId("organization", organizationId);
    const challengeId = parseId("verification", id);
    if (!this.targets) throw new Error("DNS ownership verification is not configured.");
    const current = await this.repository.get(organization, challengeId);
    if (!current) throw new Error("Ownership challenge not found.");
    if (current.method !== "dns_txt") throw new Error("Ownership challenge does not use DNS verification.");
    const target = await this.activeTarget(current.organizationId, current.targetId);
    if (!target) throw new Error("Target not found.");
    const lookup = await lookupOwnershipTxtRecords(target.normalizedOrigin, { resolver: this.txtResolver, ...(this.dnsTimeoutMs === undefined ? {} : { timeoutMs: this.dnsTimeoutMs }) });
    if (!lookup.ok) {
      if (lookup.reason === "invalid_host") throw new Error("Target origin has no DNS hostname.");
      if (lookup.reason === "timeout") throw new Error("DNS ownership lookup timed out.");
      throw new Error("DNS ownership record not found.");
    }
    return this.repository.transact(async (repository) => {
      const challenge = await repository.get(organization, challengeId);
      if (!challenge) throw new Error("Ownership challenge not found.");
      if (challenge.status !== "pending") throw new Error("Ownership challenge is not pending.");
      if (this.clock().getTime() >= Date.parse(challenge.expiresAt)) {
        await repository.update(Object.freeze({ ...challenge, status: "expired" as const }));
        throw new Error("Ownership challenge has expired.");
      }
      const matched = lookup.values.find((value) => digest(value.trim()) === challenge.tokenHash);
      if (matched === undefined) throw new Error("DNS ownership record not found.");
      const verified = Object.freeze({ ...challenge, evidenceHash: digest(`${lookup.recordName} TXT ${matched.trim()}`), status: "verified" as const, verifiedAt: this.clock().toISOString() });
      await repository.update(verified);
      await this.audit?.record({ action: "target.ownership_challenge.verified", organizationId, targetId: challenge.id, targetType: "verification" });
      return verified;
    });
  }

  /** Requires an existing, non-archived target; a no-op without `targets`. */
  private async activeTarget(organizationId: OpaqueId<"organization">, targetId: OpaqueId<"target">): Promise<Target | undefined> {
    if (!this.targets) return undefined;
    const target = await this.targets.get(organizationId, targetId);
    if (!target) throw new Error("Target not found.");
    assertTargetAcceptsWork(target);
    return target;
  }

  async revoke(organizationId: string, id: string): Promise<void> {
    const organization = parseId("organization", organizationId);
    const challengeId = parseId("verification", id);
    await this.repository.transact(async (repository) => {
      const challenge = await repository.get(organization, challengeId);
      if (!challenge) throw new Error("Ownership challenge not found.");
      if (challenge.status === "pending") await repository.update(Object.freeze({ ...challenge, status: "revoked" as const }));
    });
    await this.audit?.record({ action: "target.ownership_challenge.revoked", organizationId, targetId: challengeId, targetType: "verification" });
  }

  list(organizationId: string, targetId: string): Promise<readonly OwnershipChallenge[]> { return this.repository.list(parseId("organization", organizationId), parseId("target", targetId)); }
}

export class InMemoryOwnershipRepository implements OwnershipRepository {
  private readonly challenges = new Map<string, OwnershipChallenge>();
  private queue: Promise<void> = Promise.resolve();
  insert(challenge: OwnershipChallenge): Promise<void> { if ([...this.challenges.values()].some((candidate) => candidate.organizationId === challenge.organizationId && candidate.targetId === challenge.targetId && candidate.method === challenge.method && candidate.status === "pending")) return Promise.reject(new Error("A pending challenge already exists.")); this.challenges.set(challenge.id, challenge); return Promise.resolve(); }
  get(organizationId: OpaqueId<"organization">, id: OpaqueId<"verification">): Promise<OwnershipChallenge | undefined> { const challenge = this.challenges.get(id); return Promise.resolve(challenge?.organizationId === organizationId ? challenge : undefined); }
  update(challenge: OwnershipChallenge): Promise<void> { this.challenges.set(challenge.id, challenge); return Promise.resolve(); }
  list(organizationId: OpaqueId<"organization">, targetId: OpaqueId<"target">): Promise<readonly OwnershipChallenge[]> { return Promise.resolve([...this.challenges.values()].filter((challenge) => challenge.organizationId === organizationId && challenge.targetId === targetId)); }
  transact<T>(work: (repository: OwnershipRepository) => Promise<T>): Promise<T> {
    // Serialize transactions through a promise chain. A failing transaction
    // still releases the queue so later work is not blocked behind it.
    const run = this.queue.then(() => work(this));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
