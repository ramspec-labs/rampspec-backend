import { createId, parseId, type OpaqueId } from "../../../domain/src/index.js";

export interface Report {
  readonly createdAt: string;
  readonly evidenceManifestHash: string;
  readonly id: OpaqueId<"report">;
  readonly organizationId: OpaqueId<"organization">;
  readonly reportHash: string;
  readonly runId: OpaqueId<"run">;
  readonly schemaVersion: string;
  readonly status: "draft" | "finalized" | "signed";
}

export interface ReportRepository {
  list(organizationId: OpaqueId<"organization">): Promise<readonly Report[]>;
  get(
    organizationId: OpaqueId<"organization">,
    id: OpaqueId<"report">,
  ): Promise<Report | undefined>;
  insert(report: Report): Promise<void>;
  update(report: Report): Promise<void>;
}

export interface ReportPage {
  readonly items: readonly Report[];
  readonly nextCursor: string | null;
}

const cursorPrefix = "reportcursor_";

function encodeCursor(index: number): string {
  return `${cursorPrefix}${Buffer.from(String(index), "utf8").toString("base64url")}`;
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!cursor.startsWith(cursorPrefix)) throw new Error("Invalid report cursor.");
  const index = Number(
    Buffer.from(cursor.slice(cursorPrefix.length), "base64url").toString("utf8"),
  );
  if (!Number.isSafeInteger(index) || index < 0) throw new Error("Invalid report cursor.");
  return index;
}

export class ReportService {
  private readonly clock: () => Date;
  private readonly repository: ReportRepository;

  constructor(options: {
    readonly clock?: () => Date;
    readonly repository: ReportRepository;
  }) {
    this.clock = options.clock ?? (() => new Date());
    this.repository = options.repository;
  }

  async list(
    organizationId: string,
    cursor?: string,
    limit = 25,
  ): Promise<ReportPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error("Invalid page limit.");
    const organization = parseId("organization", organizationId);
    const reports = [...(await this.repository.list(organization))].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt, "en") || a.id.localeCompare(b.id, "en"),
    );
    const start = decodeCursor(cursor);
    const items = reports.slice(start, start + limit);
    return {
      items,
      nextCursor:
        start + items.length < reports.length
          ? encodeCursor(start + items.length)
          : null,
    };
  }

  async get(organizationId: string, id: string): Promise<Report> {
    const organization = parseId("organization", organizationId);
    const report = await this.repository.get(organization, parseId("report", id));
    if (!report) throw new Error("Report not found.");
    return report;
  }
}

export class InMemoryReportRepository implements ReportRepository {
  private readonly reports = new Map<string, Report>();

  list(organizationId: OpaqueId<"organization">): Promise<readonly Report[]> {
    return Promise.resolve(
      [...this.reports.values()].filter(
        (report) => report.organizationId === organizationId,
      ),
    );
  }

  get(
    organizationId: OpaqueId<"organization">,
    id: OpaqueId<"report">,
  ): Promise<Report | undefined> {
    const report = this.reports.get(id);
    return Promise.resolve(
      report?.organizationId === organizationId ? report : undefined,
    );
  }

  insert(report: Report): Promise<void> {
    this.reports.set(report.id, report);
    return Promise.resolve();
  }

  update(report: Report): Promise<void> {
    this.reports.set(report.id, report);
    return Promise.resolve();
  }
}
