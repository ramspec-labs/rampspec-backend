import { describe, expect, it, vi } from "vitest";

import {
  GitHubRepositoryService,
  InMemoryGitHubRepositoryRepository,
} from "./repositories.js";

describe("GitHub Repository Service", () => {
  describe("register", () => {
    it("registers a valid repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const result = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      expect(result.repositoryOwner).toBe("rampsec-labs");
      expect(result.repositoryName).toBe("rampspec-backend");
      expect(result.repositoryUrl).toBe(
        "https://github.com/rampsec-labs/rampspec-backend",
      );
      expect(result.githubInstallationId).toBe(12345);
      expect(result.status).toBe("active");
      expect(result.createdAt).toBeDefined();
    });

    it("rejects duplicate repository registration", async () => {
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

    it("allows same repository name in different organizations", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const result1 = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const result2 = await service.register({
        githubInstallationId: 67890,
        integrationId: "integration_00000000-0000-4000-8000-000000000001",
        organizationId: "organization_00000000-0000-4000-8000-000000000001",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      expect(result1.id).not.toBe(result2.id);
      expect(result1.organizationId).not.toBe(result2.organizationId);
    });

    it("rejects invalid repository owner", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 12345,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: "owner@invalid",
        }),
      ).rejects.toThrow(
        "Repository owner contains invalid characters. Only alphanumeric, dashes, underscores, and dots are allowed.",
      );
    });

    it("rejects empty repository owner", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 12345,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: "",
        }),
      ).rejects.toThrow(
        "Repository owner must be between 1 and 255 characters.",
      );
    });

    it("rejects owner exceeding 255 characters", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const longOwner = "a".repeat(256);

      await expect(
        service.register({
          githubInstallationId: 12345,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: longOwner,
        }),
      ).rejects.toThrow(
        "Repository owner must be between 1 and 255 characters.",
      );
    });

    it("rejects invalid repository name", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 12345,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "name@invalid",
          repositoryOwner: "valid-owner",
        }),
      ).rejects.toThrow(
        "Repository name contains invalid characters. Only alphanumeric, dashes, underscores, and dots are allowed.",
      );
    });

    it("rejects empty repository name", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 12345,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "",
          repositoryOwner: "valid-owner",
        }),
      ).rejects.toThrow(
        "Repository name must be between 1 and 255 characters.",
      );
    });

    it("rejects invalid GitHub installation ID", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: -1,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: "valid-owner",
        }),
      ).rejects.toThrow("GitHub installation ID must be a positive integer.");
    });

    it("rejects zero GitHub installation ID", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 0,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: "valid-owner",
        }),
      ).rejects.toThrow("GitHub installation ID must be a positive integer.");
    });

    it("rejects non-integer GitHub installation ID", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.register({
          githubInstallationId: 12345.5,
          integrationId: "integration_00000000-0000-4000-8000-000000000000",
          organizationId: "organization_00000000-0000-4000-8000-000000000000",
          repositoryName: "valid-name",
          repositoryOwner: "valid-owner",
        }),
      ).rejects.toThrow("GitHub installation ID must be a positive integer.");
    });
  });

  describe("list", () => {
    it("lists all repositories for an organization", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo1",
        repositoryOwner: "owner1",
      });

      await service.register({
        githubInstallationId: 67890,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo2",
        repositoryOwner: "owner2",
      });

      const repos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );
      expect(repos).toHaveLength(2);
      expect(repos.map((r) => r.repositoryName)).toEqual(
        expect.arrayContaining(["repo1", "repo2"]),
      );
    });

    it("returns empty list for organization with no repositories", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const repos = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );
      expect(repos).toHaveLength(0);
    });

    it("isolates repositories by organization", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "repo1",
        repositoryOwner: "owner1",
      });

      await service.register({
        githubInstallationId: 67890,
        integrationId: "integration_00000000-0000-4000-8000-000000000001",
        organizationId: "organization_00000000-0000-4000-8000-000000000001",
        repositoryName: "repo1",
        repositoryOwner: "owner1",
      });

      const repos1 = await service.list(
        "organization_00000000-0000-4000-8000-000000000000",
      );
      const repos2 = await service.list(
        "organization_00000000-0000-4000-8000-000000000001",
      );

      expect(repos1).toHaveLength(1);
      expect(repos2).toHaveLength(1);
      expect(repos1[0]?.id).not.toBe(repos2[0]?.id);
    });
  });

  describe("get", () => {
    it("retrieves a repository by ID", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const retrieved = await service.get(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      expect(retrieved).toEqual(registered);
    });

    it("returns undefined for non-existent repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const retrieved = await service.get(
        "organization_00000000-0000-4000-8000-000000000000",
        "github_repo_00000000-0000-4000-8000-000000000000",
      );

      expect(retrieved).toBeUndefined();
    });

    it("enforces organization isolation", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const retrieved = await service.get(
        "organization_00000000-0000-4000-8000-000000000001",
        registered.id,
      );

      expect(retrieved).toBeUndefined();
    });
  });

  describe("getByOwnerAndName", () => {
    it("retrieves a repository by owner and name", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const retrieved = await service.getByOwnerAndName(
        "organization_00000000-0000-4000-8000-000000000000",
        "rampsec-labs",
        "rampspec-backend",
      );

      expect(retrieved).toEqual(registered);
    });

    it("returns undefined for non-existent repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const retrieved = await service.getByOwnerAndName(
        "organization_00000000-0000-4000-8000-000000000000",
        "unknown-owner",
        "unknown-repo",
      );

      expect(retrieved).toBeUndefined();
    });

    it("validates owner and name", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.getByOwnerAndName(
          "organization_00000000-0000-4000-8000-000000000000",
          "owner@invalid",
          "valid-name",
        ),
      ).rejects.toThrow(
        "Repository owner contains invalid characters. Only alphanumeric, dashes, underscores, and dots are allowed.",
      );
    });
  });

  describe("suspend and reactivate", () => {
    it("suspends an active repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const suspended = await service.suspend(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      expect(suspended.status).toBe("suspended");
      expect(suspended.updatedAt).not.toEqual(registered.updatedAt);
    });

    it("reactivates a suspended repository", async () => {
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

      const reactivated = await service.reactivate(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      expect(reactivated.status).toBe("active");
    });

    it("idempotently suspends a repository", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const registered = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const first = await service.suspend(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      const second = await service.suspend(
        "organization_00000000-0000-4000-8000-000000000000",
        registered.id,
      );

      expect(second.status).toBe("suspended");
      expect(second.updatedAt).toBe(first.updatedAt);
    });

    it("throws for non-existent repository on suspend", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.suspend(
          "organization_00000000-0000-4000-8000-000000000000",
          "github_repo_00000000-0000-4000-8000-000000000000",
        ),
      ).rejects.toThrow("Repository not found.");
    });

    it("throws for non-existent repository on reactivate", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      await expect(
        service.reactivate(
          "organization_00000000-0000-4000-8000-000000000000",
          "github_repo_00000000-0000-4000-8000-000000000000",
        ),
      ).rejects.toThrow("Repository not found.");
    });
  });

  describe("deterministic behavior", () => {
    it("produces consistent repository URLs", async () => {
      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({ repository: repo });

      const result1 = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      const repo2 = new InMemoryGitHubRepositoryRepository();
      const service2 = new GitHubRepositoryService({ repository: repo2 });

      const result2 = await service2.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      expect(result1.repositoryUrl).toBe(result2.repositoryUrl);
    });

    it("respects injected clock", async () => {
      const fixedTime = new Date("2024-01-01T00:00:00Z");
      const clock = vi.fn(() => fixedTime);

      const repo = new InMemoryGitHubRepositoryRepository();
      const service = new GitHubRepositoryService({
        clock,
        repository: repo,
      });

      const result = await service.register({
        githubInstallationId: 12345,
        integrationId: "integration_00000000-0000-4000-8000-000000000000",
        organizationId: "organization_00000000-0000-4000-8000-000000000000",
        repositoryName: "rampspec-backend",
        repositoryOwner: "rampsec-labs",
      });

      expect(result.createdAt).toBe(fixedTime.toISOString());
      expect(result.updatedAt).toBe(fixedTime.toISOString());
    });
  });
});
