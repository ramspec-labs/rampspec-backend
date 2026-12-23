import { describe, expect, it } from "vitest";

import { validateGitHubWebhookBinding } from "./github-webhook.js";
import { InMemoryGitHubRepositoryRepository } from "./repositories.js";
import { GitHubRepositoryService } from "./repositories.js";

describe("GitHub Webhook Binding Validation", () => {
  describe("validateGitHubWebhookBinding", () => {
    it("validates a webhook event from a registered repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const payload = {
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

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(true);
      expect(result.repository).toEqual(registered);
    });

    it("rejects webhook from unregistered repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const payload = {
        repository: {
          name: "unknown-repo",
          owner: {
            login: "unknown-owner",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("repository-not-found");
    });

    it("rejects webhook with mismatched installation ID", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 99999, // Wrong installation ID
          },
        },
      };

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("installation-mismatch");
    });

    it("rejects webhook from suspended repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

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

      const payload = {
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

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("repository-suspended");
    });

    it("handles case-insensitive repository names", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "RampSpec-Backend",
        repositoryOwner: "RampSec-Labs",
      });

      // GitHub sends lowercase names in webhook events
      const payload = {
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

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(true);
      expect(result.repository).toEqual(registered);
    });

    it("rejects null payload", () => {
      const result = validateGitHubWebhookBinding(null, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without repository", () => {
      const payload = { someField: "value" };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload with non-object repository", () => {
      const payload = { repository: "not-an-object" };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without repository owner", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          installation: {
            id: 12345,
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without owner login", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {},
          installation: {
            id: 12345,
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without repository name", () => {
      const payload = {
        repository: {
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 12345,
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without installation", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload without installation ID", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {},
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload with non-numeric installation ID", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: "not-a-number",
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload with zero installation ID", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: 0,
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("rejects payload with negative installation ID", () => {
      const payload = {
        repository: {
          name: "rampspec-backend",
          owner: {
            login: "rampsec-labs",
          },
          installation: {
            id: -1,
          },
        },
      };

      const result = validateGitHubWebhookBinding(payload, []);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("malformed-payload");
    });

    it("validates against multiple registered repositories", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo1",
        repositoryOwner: "owner1",
      });

      const repo2 = await service.register({
        githubInstallationId: 67890,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo2",
        repositoryOwner: "owner2",
      });

      await service.register({
        githubInstallationId: 11111,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo3",
        repositoryOwner: "owner3",
      });

      const payload = {
        repository: {
          name: "repo2",
          owner: {
            login: "owner2",
          },
          installation: {
            id: 67890,
          },
        },
      };

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(true);
      expect(result.repository).toEqual(repo2);
    });

    it("returns empty list when no repositories match", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const payload = {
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

      const registeredRepos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );

      const result = validateGitHubWebhookBinding(payload, registeredRepos);

      expect(result.bound).toBe(false);
      expect(result.error).toBe("repository-not-found");
    });
  });
});
