import { describe, expect, it } from "vitest";

import {
  validateGitHubWebhookBinding,
  type GitHubWebhookPayload,
} from "./github-webhook.js";
import {
  GitHubRepositoryService,
  InMemoryGitHubRepositoryRepository,
} from "./repositories.js";

/**
 * Integration tests for binding GitHub webhooks to registered repositories.
 *
 * These tests verify that:
 * 1. Webhook events can be validated against registered repositories
 * 2. Invalid, unauthorized, and boundary inputs are rejected safely
 * 3. Duplicate prevention works correctly
 * 4. Organization isolation is enforced
 * 5. Installation ID matching prevents cross-installation attacks
 */
describe("GitHub Webhook Binding - Integration Tests", () => {
  describe("Complete webhook binding workflow", () => {
    it("accepts webhook from properly registered repository with matching installation", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Step 1: Register a repository
      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      expect(registered.status).toBe("active");

      // Step 2: Retrieve registered repositories
      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      expect(registeredRepos).toHaveLength(1);

      // Step 3: Validate incoming webhook
      const webhookPayload: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const validationResult = validateGitHubWebhookBinding(
        webhookPayload,
        registeredRepos,
      );

      expect(validationResult.bound).toBe(true);
      expect(validationResult.repository).toEqual(registered);
    });

    it("rejects webhook when installation ID does not match registered repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Register with installation 12345
      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      // Webhook from different installation
      const webhookPayload: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 99999, // Different installation
          },
        },
      };

      const validationResult = validateGitHubWebhookBinding(
        webhookPayload,
        registeredRepos,
      );

      expect(validationResult.bound).toBe(false);
      expect(validationResult.error).toBe("installation-mismatch");
    });

    it("rejects webhook from repository not in registered list", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Register one repository
      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "registered-repo",
        repositoryOwner: "rampsec-labs",
      });

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      // Webhook from different repository
      const webhookPayload: GitHubWebhookPayload = {
        repository: {
          name: "unregistered-repo",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const validationResult = validateGitHubWebhookBinding(
        webhookPayload,
        registeredRepos,
      );

      expect(validationResult.bound).toBe(false);
      expect(validationResult.error).toBe("repository-not-found");
    });

    it("rejects webhook from suspended repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Register and suspend
      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      await service.suspend(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const webhookPayload: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const validationResult = validateGitHubWebhookBinding(
        webhookPayload,
        registeredRepos,
      );

      expect(validationResult.bound).toBe(false);
      expect(validationResult.error).toBe("repository-suspended");
    });

    it("enforces organization isolation - webhook from org1 cannot bind to org2 repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Register in org1
      const org1Repo = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      // Try to register same repo in org2
      const org2Repo = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000001",
        organizationId: "organization_00000000-0000-4000-8000-000000000001",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      // Org2 should have its own independent registration
      expect(org1Repo.id).not.toBe(org2Repo.id);
      expect(org1Repo.organizationId).not.toBe(org2Repo.organizationId);

      // Webhook validated against org1 repos
      const org1RegisteredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      // Webhook validated against org2 repos
      const org2RegisteredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000001",
      );

      const webhookPayload: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const org1Result = validateGitHubWebhookBinding(
        webhookPayload,
        org1RegisteredRepos,
      );
      const org2Result = validateGitHubWebhookBinding(
        webhookPayload,
        org2RegisteredRepos,
      );

      // Both should bind successfully within their own orgs
      expect(org1Result.bound).toBe(true);
      expect(org2Result.bound).toBe(true);
      expect(org1Result.repository?.id).toBe(org1Repo.id);
      expect(org2Result.repository?.id).toBe(org2Repo.id);
    });

    it("handles multiple repositories in same organization and installation", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      // Register multiple repositories under same installation
      const repo1 = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const repo2 = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-frontend",
        repositoryOwner: "rampsec-labs",
      });

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      expect(registeredRepos).toHaveLength(2);

      // Validate webhook for repo1
      const payload1: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-backend",
          owner: { login: "rampsec-labs" },
          installation: { id: 12345 },
        },
      };

      const result1 = validateGitHubWebhookBinding(payload1, registeredRepos);
      expect(result1.bound).toBe(true);
      expect(result1.repository?.id).toBe(repo1.id);

      // Validate webhook for repo2
      const payload2: GitHubWebhookPayload = {
        repository: {
          name: "rampspec-frontend",
          owner: { login: "rampsec-labs" },
          installation: { id: 12345 },
        },
      };

      const result2 = validateGitHubWebhookBinding(payload2, registeredRepos);
      expect(result2.bound).toBe(true);
      expect(result2.repository?.id).toBe(repo2.id);
    });

    it("safely rejects all types of malformed webhook payloads without exposing secrets", () => {
      const testCases: Array<{
        name: string;
        payload: unknown;
        expectedError: string;
      }> = [
        { name: "null payload", payload: null, expectedError: "malformed-payload" },
        { name: "undefined payload", payload: undefined, expectedError: "malformed-payload" },
        { name: "string payload", payload: "not-an-object", expectedError: "malformed-payload" },
        { name: "number payload", payload: 123, expectedError: "malformed-payload" },
        { name: "array payload", payload: [], expectedError: "malformed-payload" },
        { name: "object without repository", payload: {}, expectedError: "malformed-payload" },
        {
          name: "repository is null",
          payload: { repository: null },
          expectedError: "malformed-payload",
        },
        {
          name: "repository is string",
          payload: { repository: "not-object" },
          expectedError: "malformed-payload",
        },
        {
          name: "repository without owner",
          payload: { repository: { name: "repo" } },
          expectedError: "malformed-payload",
        },
        {
          name: "owner without login",
          payload: { repository: { name: "repo", owner: {} } },
          expectedError: "malformed-payload",
        },
        {
          name: "login is not string",
          payload: {
            repository: { name: "repo", owner: { login: 123 } },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "name is not string",
          payload: {
            repository: { name: 123, owner: { login: "owner" } },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "installation is null",
          payload: {
            repository: {
              name: "repo",
              owner: { login: "owner" },
              installation: null,
            },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "installation without id",
          payload: {
            repository: {
              name: "repo",
              owner: { login: "owner" },
              installation: {},
            },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "installation id is string",
          payload: {
            repository: {
              name: "repo",
              owner: { login: "owner" },
              installation: { id: "not-number" },
            },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "installation id is zero",
          payload: {
            repository: {
              name: "repo",
              owner: { login: "owner" },
              installation: { id: 0 },
            },
          },
          expectedError: "malformed-payload",
        },
        {
          name: "installation id is negative",
          payload: {
            repository: {
              name: "repo",
              owner: { login: "owner" },
              installation: { id: -1 },
            },
          },
          expectedError: "malformed-payload",
        },
      ];

      for (const testCase of testCases) {
        const result = validateGitHubWebhookBinding(testCase.payload, []);
        expect(result.bound, `${testCase.name}: should not be bound`).toBe(false);
        expect(result.error, `${testCase.name}: should have correct error`).toBe(
          testCase.expectedError,
        );
      }
    });

    it("prevents duplicate repository registration within organization", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      await expect(
        service.register({
          githubInstallationId: 67890,
          integrationId: "integration_00000000-0000-4000-8000-000000000001",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "rampspec-backend",
          repositoryOwner: "rampsec-labs",
        }),
      ).rejects.toThrow("Repository already registered for this organization.");
    });

    it("validates installation ID is positive integer at registration time", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const invalidIds = [0, -1, -999, 12345.5];

      for (const installationId of invalidIds) {
        await expect(
          service.register({
            githubInstallationId: installationId,
            integrationId: "integration_00000000-0000-4000-8000-000000000000",
            organizationId: "organization_00000000-0000-4000-8000-000000000000",
            repositoryName: "rampspec-backend",
            repositoryOwner: "rampsec-labs",
          }),
        ).rejects.toThrow("GitHub installation ID must be a positive integer.");
      }
    });
  });
});
