-- rampspec:transaction required
-- GitHub repository bindings enable signed webhook events to be validated
-- against registered repositories within a tenant organization. Each repository
-- binding is tenant-scoped and includes the GitHub App installation ID to
-- ensure webhooks are validated against the correct installation.
--
-- The repository_owner and repository_name fields are denormalized for query
-- efficiency and are immutable once created. The github_installation_id field
-- is used to validate that webhook events originate from the expected GitHub
-- App installation, preventing webhook acceptance from unauthorized sources.
CREATE TABLE rampspec.github_repositories (
  id text PRIMARY KEY CHECK (id ~ '^github_repo_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  organization_id text NOT NULL REFERENCES rampspec.organizations(id) ON DELETE CASCADE,
  integration_id text NOT NULL REFERENCES rampspec.integrations(organization_id, id) ON DELETE CASCADE,
  repository_owner text NOT NULL CHECK (length(repository_owner) BETWEEN 1 AND 255),
  repository_name text NOT NULL CHECK (length(repository_name) BETWEEN 1 AND 255),
  repository_url text NOT NULL CHECK (repository_url ~ '^https://github.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'),
  github_installation_id bigint NOT NULL CHECK (github_installation_id > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, repository_owner, repository_name),
  FOREIGN KEY (organization_id, integration_id)
    REFERENCES rampspec.integrations(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX github_repositories_integration_id_idx
  ON rampspec.github_repositories (organization_id, integration_id);

CREATE INDEX github_repositories_owner_name_idx
  ON rampspec.github_repositories (organization_id, repository_owner, repository_name);

COMMENT ON TABLE rampspec.github_repositories IS
  'Registered GitHub repositories for webhook event binding. Each repository binding is tenant-scoped and includes the GitHub App installation ID for validation.';

COMMENT ON COLUMN rampspec.github_repositories.github_installation_id IS
  'GitHub App installation ID used to validate that webhook events originate from the expected installation.';

ALTER TABLE rampspec.github_repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE rampspec.github_repositories FORCE ROW LEVEL SECURITY;
CREATE POLICY github_repositories_tenant ON rampspec.github_repositories
  USING (organization_id = rampspec.current_organization_id())
  WITH CHECK (organization_id = rampspec.current_organization_id());
