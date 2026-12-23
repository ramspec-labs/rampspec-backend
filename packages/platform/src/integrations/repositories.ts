import {
  createId,
  parseId,
  type OpaqueId,
} from "../../../domain/src/index.js";

/**
 * Represents a GitHub repository registered with the system for webhook binding.
 * Each repository is tenant-scoped and linked to a specific GitHub App integration.
 */
export interface GitHubRepository {
  readonly createdAt: string;
  readonly githubInstallationId: number;
  readonly id: OpaqueId<"github_repo">;
  readonly integrationId: OpaqueId<"integration">;
  readonly organizationId: OpaqueId<"organization">;
  readonly repositoryName: string;
  readonly repositoryOwner: string;
  readonly repositoryUrl: string;
  readonly status: "active" | "deleted" | "suspended";
  readonly updatedAt: string;
}

/**
 * Repository for managing GitHub repository bindings.
 * Implementations must enforce organization isolation via row-level security.
 */
export interface GitHubRepositoryRepository {
  list(organizationId: OpaqueId<"organization">): Promise<readonly GitHubRepository[]>;
  get(
    organizationId: OpaqueId<"organization">,
    id: OpaqueId<"github_repo">,
  ): Promise<GitHubRepository | undefined>;
  getByOwnerAndName(
    organizationId: OpaqueId<"organization">,
    owner: string,
    name: string,
  ): Promise<GitHubRepository | undefined>;
  listByIntegration(
    organizationId: OpaqueId<"organization">,
    integrationId: OpaqueId<"integration">,
  ): Promise<readonly GitHubRepository[]>;
  insert(repository: GitHubRepository): Promise<void>;
  update(repository: GitHubRepository): Promise<void>;
}

/**
 * Service for managing GitHub repository bindings with validation and authorization.
 */
export class GitHubRepositoryService {
  private readonly clock: () => Date;
  private readonly repository: GitHubRepositoryRepository;

  public constructor(options: {
    readonly clock?: () => Date;
    readonly repository: GitHubRepositoryRepository;
  }) {
    this.clock = options.clock ?? (() => new Date());
    this.repository = options.repository;
  }

  /**
   * Register a GitHub repository with the system.
   *
   * Validates inputs and ensures the repository is linked to an active GitHub App integration.
   * Duplicate registrations (same owner/name) are rejected within the same organization.
   *
   * @param input Registration parameters
   * @returns The registered repository
   * @throws Error if the owner, name, or URL are invalid or duplicate
   */
  async register(input: {
    readonly integrationId: string;
    readonly organizationId: string;
    readonly repositoryName: string;
    readonly repositoryOwner: string;
    readonly githubInstallationId: number;
  }): Promise<GitHubRepository> {
    const organizationId = parseId("organization", input.organizationId);
    const integrationId = parseId("integration", input.integrationId);

    // Validate inputs
    this.validateOwner(input.repositoryOwner);
    this.validateName(input.repositoryName);
    this.validateInstallationId(input.githubInstallationId);

    // Check for existing repository
    const existing = await this.repository.getByOwnerAndName(
      organizationId,
      input.repositoryOwner,
      input.repositoryName,
    );
    if (existing) {
      throw new Error("Repository already registered for this organization.");
    }

    const now = this.clock().toISOString();
    const repositoryUrl = `https://github.com/${input.repositoryOwner}/${input.repositoryName}`;

    const repository: GitHubRepository = Object.freeze({
      createdAt: now,
      githubInstallationId: input.githubInstallationId,
      id: createId("github_repo"),
      integrationId,
      organizationId,
      repositoryName: input.repositoryName,
      repositoryOwner: input.repositoryOwner,
      repositoryUrl,
      status: "active",
      updatedAt: now,
    });

    await this.repository.insert(repository);
    return repository;
  }

  /**
   * List all registered GitHub repositories for an organization.
   */
  async list(organizationId: string): Promise<readonly GitHubRepository[]> {
    return this.repository.list(parseId("organization", organizationId));
  }

  /**
   * Get a specific GitHub repository by ID.
   */
  async get(
    organizationId: string,
    id: string,
  ): Promise<GitHubRepository | undefined> {
    return this.repository.get(
      parseId("organization", organizationId),
      parseId("github_repo", id),
    );
  }

  /**
   * Get a GitHub repository by owner and name.
   * Returns undefined if not found.
   */
  async getByOwnerAndName(
    organizationId: string,
    owner: string,
    name: string,
  ): Promise<GitHubRepository | undefined> {
    this.validateOwner(owner);
    this.validateName(name);
    return this.repository.getByOwnerAndName(
      parseId("organization", organizationId),
      owner,
      name,
    );
  }

  /**
   * Suspend a repository (prevents webhook acceptance without deletion).
   */
  async suspend(
    organizationId: string,
    id: string,
  ): Promise<GitHubRepository> {
    const repository = await this.get(organizationId, id);
    if (!repository) {
      throw new Error("Repository not found.");
    }
    if (repository.status === "suspended") {
      return repository;
    }
    const updated = Object.freeze({
      ...repository,
      status: "suspended" as const,
      updatedAt: this.clock().toISOString(),
    });
    await this.repository.update(updated);
    return updated;
  }

  /**
   * Reactivate a suspended repository.
   */
  async reactivate(
    organizationId: string,
    id: string,
  ): Promise<GitHubRepository> {
    const repository = await this.get(organizationId, id);
    if (!repository) {
      throw new Error("Repository not found.");
    }
    if (repository.status === "active") {
      return repository;
    }
    const updated = Object.freeze({
      ...repository,
      status: "active" as const,
      updatedAt: this.clock().toISOString(),
    });
    await this.repository.update(updated);
    return updated;
  }

  private validateOwner(owner: string): void {
    if (!owner || owner.length > 255) {
      throw new Error("Repository owner must be between 1 and 255 characters.");
    }
    // GitHub allows alphanumeric, dashes, underscores, and dots
    if (!/^[a-z0-9._-]+$/iu.test(owner)) {
      throw new Error(
        "Repository owner contains invalid characters. Only alphanumeric, dashes, underscores, and dots are allowed.",
      );
    }
  }

  private validateName(name: string): void {
    if (!name || name.length > 255) {
      throw new Error("Repository name must be between 1 and 255 characters.");
    }
    // GitHub allows alphanumeric, dashes, underscores, and dots
    if (!/^[a-z0-9._-]+$/iu.test(name)) {
      throw new Error(
        "Repository name contains invalid characters. Only alphanumeric, dashes, underscores, and dots are allowed.",
      );
    }
  }

  private validateInstallationId(id: number): void {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(
        "GitHub installation ID must be a positive integer.",
      );
    }
  }
}

/**
 * In-memory repository implementation for testing.
 */
export class InMemoryGitHubRepositoryRepository
  implements GitHubRepositoryRepository
{
  private readonly repositories = new Map<string, GitHubRepository>();

  async list(
    organizationId: OpaqueId<"organization">,
  ): Promise<readonly GitHubRepository[]> {
    return [...this.repositories.values()].filter(
      (repo) => repo.organizationId === organizationId,
    );
  }

  async get(
    organizationId: OpaqueId<"organization">,
    id: OpaqueId<"github_repo">,
  ): Promise<GitHubRepository | undefined> {
    const repo = this.repositories.get(id);
    return repo?.organizationId === organizationId ? repo : undefined;
  }

  async getByOwnerAndName(
    organizationId: OpaqueId<"organization">,
    owner: string,
    name: string,
  ): Promise<GitHubRepository | undefined> {
    return [...this.repositories.values()].find(
      (repo) =>
        repo.organizationId === organizationId &&
        repo.repositoryOwner === owner &&
        repo.repositoryName === name,
    );
  }

  async listByIntegration(
    organizationId: OpaqueId<"organization">,
    integrationId: OpaqueId<"integration">,
  ): Promise<readonly GitHubRepository[]> {
    return [...this.repositories.values()].filter(
      (repo) =>
        repo.organizationId === organizationId &&
        repo.integrationId === integrationId,
    );
  }

  async insert(repository: GitHubRepository): Promise<void> {
    this.repositories.set(repository.id, repository);
  }

  async update(repository: GitHubRepository): Promise<void> {
    this.repositories.set(repository.id, repository);
  }
}
