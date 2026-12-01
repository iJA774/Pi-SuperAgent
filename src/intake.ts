import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./database.js";
import { readGitHubPages } from "./github.js";
import type { GhRunner, GitHubRecord } from "./github.js";
import { readPullRequestPages } from "./pull-requests.js";
import type { PullRequestRecord, ReviewCommentRecord } from "./pull-requests.js";
import { readCheckRunPages } from "./check-runs.js";
import type { CheckRunRecord, PullRequestCommitAssociation } from "./check-runs.js";
import type { SuperAgentConfig } from "./config.js";

export type IntakeRecord = GitHubRecord | PullRequestRecord | ReviewCommentRecord | CheckRunRecord;
export type IntakeSource = "issues" | "comments" | "pull_requests" | "review_comments" | "check_runs";
export interface IntakeEvent { id: string; source: IntakeSource; record: IntakeRecord }
export interface IntakeProgress { pages: number; complete: boolean }

function scope(repository: string): string { return repository.toLowerCase(); }
function shaKey(sha?: string): string { return sha?.toLowerCase() ?? ""; }

export function getIntakeProgress(db: DatabaseSync, repository: string, source: IntakeSource, sha?: string): IntakeProgress | null {
  const row = db.prepare("SELECT pages, complete FROM intake_progress WHERE repository = ? AND source = ? AND sha = ?").get(scope(repository), source, shaKey(sha));
  return row ? { pages: Number(row.pages), complete: row.complete === 1 } : null;
}
export function listIntakeEvents(db: DatabaseSync, repository: string): IntakeEvent[] {
  return db.prepare("SELECT id, source, payload FROM intake_events WHERE repository = ? ORDER BY rowid").all(scope(repository))
    .map(row => ({ id: String(row.id), source: row.source as IntakeSource, record: JSON.parse(String(row.payload)) as IntakeRecord }));
}
export function listPullRequestAssociations(db: DatabaseSync, repository: string, sha: string): PullRequestCommitAssociation[] {
  return db.prepare("SELECT pr_number, sha FROM intake_associations WHERE repository = ? AND sha = ? ORDER BY pr_number").all(scope(repository), shaKey(sha))
    .map(row => ({ repository, pullRequestNumber: Number(row.pr_number), sha: String(row.sha) }));
}

/** Each call replays from the first page; committed pages and scan state share a transaction. */
export async function scanIntakeSource(db: DatabaseSync, config: Pick<SuperAgentConfig, "repository">,
  source: IntakeSource, options: { sha?: string; run?: GhRunner } = {}): Promise<void> {
  const repository = config.repository;
  if (source === "check_runs" && (!options.sha || !/^[a-f0-9]{40}$/i.test(options.sha))) throw new Error("check_runs requires a full SHA");
  if (source !== "check_runs" && options.sha !== undefined) throw new Error("SHA is only valid for check_runs");
  const key = scope(repository), sha = shaKey(options.sha);
  const update = db.prepare(`INSERT INTO intake_progress (repository, source, sha, pages, complete) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(repository, source, sha) DO UPDATE SET pages = excluded.pages, complete = excluded.complete`);
  transaction(db, () => update.run(key, source, sha, 0, 0));
  const pages = source === "issues" || source === "comments" ? readGitHubPages(config, options.run, [source])
    : source === "pull_requests" || source === "review_comments" ? readPullRequestPages(config, options.run, [source])
    : readCheckRunPages(config, sha, listPullRequestAssociations(db, repository, sha), options.run);
  let count = 0;
  for await (const page of pages) {
    const pageCount = count + 1;
    transaction(db, () => {
      for (const item of page.records) {
        const payload = JSON.stringify(item);
        const identity = item.type === "check_run"
          ? [source, key, item.runId, item.headSha.toLowerCase(), item.version, item.topic.type, item.topic.number]
          : [source, key, item.platformId, item.updatedAt, item.topic.type, item.topic.number, payload];
        const id = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
        db.prepare("INSERT OR IGNORE INTO intake_events (id, repository, source, payload) VALUES (?, ?, ?, ?)").run(id, key, source, payload);
        if (item.type === "pull_request" && item.headSha) {
          db.prepare("INSERT OR IGNORE INTO intake_associations (repository, pr_number, sha) VALUES (?, ?, ?)").run(key, item.topic.number, item.headSha.toLowerCase());
        }
      }
      update.run(key, source, sha, pageCount, 0);
    });
    count = pageCount;
  }
  transaction(db, () => update.run(key, source, sha, count, 1));
}
