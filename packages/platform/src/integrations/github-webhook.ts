/**
 * GitHub webhook event validation and binding to registered repositories.
 *
 * GitHub webhook events include the repository owner and name in their payload,
 * and GitHub signs the event with the shared secret. This module validates that:
 * 1. The webhook event signature is valid (via verifyGithubSignature)
 * 2. The repository mentioned in the event is registered with the system
 * 3. The event originates from the expected GitHub App installation
 */

import type { GitHubRepository } from "./repositories.js";

/**
 * GitHub webhook event structure (payload subset relevant for binding validation).
 */
export interface GitHubWebhookPayload {
  readonly repository?: {
    readonly name?: unknown;
    readonly owner?: {
      readonly login?: unknown;
    };
    readonly full_name?: unknown;
    readonly installation?: {
      readonly id?: unknown;
    };
  };
}

/**
 * Result of validating a GitHub webhook event against registered repositories.
 */
export type GitHubWebhookValidationResult =
  | {
      readonly bound: true;
      readonly error?: undefined;
      readonly repository: GitHubRepository;
    }
  | {
      readonly bound: false;
      readonly error: GitHubWebhookValidationError;
      readonly repository?: undefined;
    };

/**
 * Specific reasons why a GitHub webhook event could not be bound to a repository.
 */
export type GitHubWebhookValidationError =
  | "installation-mismatch"
  | "malformed-payload"
  | "repository-not-found"
  | "repository-suspended";

/**
 * Validate that a GitHub webhook event is bound to a registered repository.
 *
 * @param payload The GitHub webhook event payload (should be parsed from raw request body)
 * @param registeredRepositories List of repositories registered for the organization
 * @returns Validation result indicating whether the event can be accepted and which repository it's bound to
 *
 * @example
 * const payload = JSON.parse(webhookBody);
 * const result = validateGitHubWebhookBinding(payload, registeredRepos);
 *
 * if (result.bound) {
 *   // Event is from a registered repository
 *   console.log(`Event from ${result.repository.repositoryOwner}/${result.repository.repositoryName}`);
 * } else {
 *   // Event cannot be accepted
 *   console.log(`Webhook validation failed: ${result.error}`);
 * }
 */
export function validateGitHubWebhookBinding(
  payload: unknown,
  registeredRepositories: readonly GitHubRepository[],
): GitHubWebhookValidationResult {
  // Validate payload structure
  if (
    !payload ||
    typeof payload !== "object" ||
    !("repository" in payload)
  ) {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  const data = payload as GitHubWebhookPayload;
  const repo = data.repository;

  if (!repo || typeof repo !== "object") {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  // Extract and validate repository owner
  const owner = repo.owner;
  if (!owner || typeof owner !== "object" || typeof owner.login !== "string") {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  // Extract and validate repository name
  if (typeof repo.name !== "string") {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  // Extract and validate GitHub installation ID
  const installation = repo.installation;
  if (!installation || typeof installation !== "object") {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  const installationId = installation.id;
  if (typeof installationId !== "number" || installationId <= 0) {
    return {
      bound: false,
      error: "malformed-payload",
    };
  }

  // Find matching registered repository
  const repositoryOwner = owner.login.toLowerCase();
  const repositoryName = repo.name.toLowerCase();

  const registered = registeredRepositories.find(
    (r) =>
      r.repositoryOwner.toLowerCase() === repositoryOwner &&
      r.repositoryName.toLowerCase() === repositoryName,
  );

  if (!registered) {
    return {
      bound: false,
      error: "repository-not-found",
    };
  }

  // Validate installation ID matches
  if (registered.githubInstallationId !== installationId) {
    return {
      bound: false,
      error: "installation-mismatch",
    };
  }

  // Validate repository is not suspended
  if (registered.status === "suspended") {
    return {
      bound: false,
      error: "repository-suspended",
    };
  }

  return {
    bound: true,
    repository: registered,
  };
}
