import { eventKey } from "./intake-identity.js";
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
  return db.prepare(`SELECT e.id, e.source, e.payload FROM intake_events e
    JOIN intake_event_keys k ON k.event_id = e.id
    WHERE e.repository = ? ORDER BY e.rowid`).all(scope(repository))
    .map(row => ({ id: String(row.id), source: row.source as IntakeSource, record: JSON.parse(String(row.payload)) as IntakeRecord }));
}
/** Resolve any retained historical ID, including an old duplicate, to its canonical event. */
export function resolveIntakeEventId(db: DatabaseSync, id: string): string | null {
  const row = db.prepare("SELECT repository, source, payload FROM intake_events WHERE id = ?").get(id);
  if (!row) return null;
  const key = eventKey(row.source as IntakeSource, String(row.repository), JSON.parse(String(row.payload)) as IntakeRecord);
  const canonical = db.prepare("SELECT event_id FROM intake_event_keys WHERE key = ?").get(key);
  return canonical ? String(canonical.event_id) : null;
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
  const start = db.prepare(`INSERT INTO intake_progress (repository, source, sha, pages, complete, generation) VALUES (?, ?, ?, 0, 0, 1)
    ON CONFLICT(repository, source, sha) DO UPDATE SET pages = 0, complete = 0, generation = generation + 1`);
  const update = db.prepare("UPDATE intake_progress SET pages = ?, complete = ? WHERE repository = ? AND source = ? AND sha = ? AND generation = ?");
  const generation = transaction(db, () => {
    start.run(key, source, sha);
    return Number(db.prepare("SELECT generation FROM intake_progress WHERE repository = ? AND source = ? AND sha = ?").get(key, source, sha)!.generation);
  });
  const setProgress = (pages: number, complete: number) => {
    if (update.run(pages, complete, key, source, sha, generation).changes !== 1) throw new Error(`Intake scan superseded for ${repository} ${source} ${sha}`);
  };
  const pages = source === "issues" || source === "comments" ? readGitHubPages(config, options.run, [source])
    : source === "pull_requests" || source === "review_comments" ? readPullRequestPages(config, options.run, [source])
    : readCheckRunPages(config, sha, listPullRequestAssociations(db, repository, sha), options.run);
  let count = 0;
  for await (const page of pages) {
    const pageCount = count + 1;
    transaction(db, () => {
      for (const item of page.records) {
        const payload = JSON.stringify(item);
        const id = eventKey(source, key, item);
        const added = db.prepare("INSERT OR IGNORE INTO intake_event_keys (key, event_id) VALUES (?, ?)").run(id, id);
        if (added.changes === 1) db.prepare("INSERT INTO intake_events (id, repository, source, payload) VALUES (?, ?, ?, ?)").run(id, key, source, payload);
        if (item.type === "pull_request" && item.headSha) {
          db.prepare("INSERT OR IGNORE INTO intake_associations (repository, pr_number, sha) VALUES (?, ?, ?)").run(key, item.topic.number, item.headSha.toLowerCase());
        }
      }
      setProgress(pageCount, 0);
    });
    count = pageCount;
  }
  transaction(db, () => setProgress(count, 1));
}
