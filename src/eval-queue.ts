import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./database.js";
import { resolveIntakeEventId } from "./intake.js";
import type { IntakeEvent } from "./intake.js";
import type { GitHubTopic } from "./github.js";
import type { AdmissionDecision } from "./admission.js";

export interface EvalMember { eventId: string; admission: AdmissionDecision }
export interface EvalBatch { id: string; topic: GitHubTopic; status: "in_flight" | "completed"; members: EvalMember[] }
export interface PendingEval extends EvalMember { topic: GitHubTopic }

function topicValues(topic: GitHubTopic): [string, string, number] {
  if (!/^[^/\s]+\/[^/\s]+$/.test(topic.repository) || !["issue", "pull_request"].includes(topic.type) || !Number.isSafeInteger(topic.number) || topic.number <= 0) throw new Error("Invalid queue topic");
  return [topic.repository.toLowerCase(), topic.type, topic.number];
}
function parseMember(row: Record<string, unknown>): EvalMember {
  return { eventId: String(row.event_id), admission: JSON.parse(String(row.admission)) as AdmissionDecision };
}

/** Enqueue only the persisted event as evaluated; aliases resolve to their canonical ID. */
export function enqueueEval(db: DatabaseSync, event: IntakeEvent, decision: AdmissionDecision): boolean {
  if (decision.eventId !== event.id || !["explicit_request", "candidate"].includes(decision.decision) ||
      typeof decision.policyVersion !== "string" || !decision.policyVersion.trim() || typeof decision.reason !== "string" || !decision.reason) return false;
  return transaction(db, () => {
    const stored = db.prepare("SELECT source, payload FROM intake_events WHERE id = ?").get(event.id);
    if (!stored || stored.source !== event.source || !isDeepStrictEqual(JSON.parse(String(stored.payload)), event.record)) return false;
    const canonical = resolveIntakeEventId(db, event.id);
    if (!canonical) return false;
    const canonicalRow = db.prepare("SELECT payload FROM intake_events WHERE id = ?").get(canonical);
    if (!canonicalRow) return false;
    const topic = (JSON.parse(String(canonicalRow.payload)) as IntakeEvent["record"]).topic;
    const [repository, type, number] = topicValues(topic);
    return db.prepare("INSERT OR IGNORE INTO eval_entries (event_id, repository, topic_type, topic_number, admission) VALUES (?, ?, ?, ?, ?)")
      .run(canonical, repository, type, number, JSON.stringify(decision)).changes === 1;
  });
}

export function listPendingEvals(db: DatabaseSync, topic: GitHubTopic): PendingEval[] {
  const [repository, type, number] = topicValues(topic);
  return db.prepare("SELECT event_id, admission FROM eval_entries WHERE repository = ? AND topic_type = ? AND topic_number = ? AND batch_id IS NULL ORDER BY rowid")
    .all(repository, type, number).map(row => ({ ...parseMember(row), topic: { repository, type: type as GitHubTopic["type"], number } }));
}

export function getEvalBatch(db: DatabaseSync, id: string): EvalBatch | null {
  const row = db.prepare("SELECT repository, topic_type, topic_number, status FROM eval_batches WHERE id = ?").get(id);
  if (!row) return null;
  const members = db.prepare("SELECT event_id, admission FROM eval_entries WHERE batch_id = ? ORDER BY rowid").all(id).map(parseMember);
  return { id, topic: { repository: String(row.repository), type: row.topic_type as GitHubTopic["type"], number: Number(row.topic_number) }, status: row.status as EvalBatch["status"], members };
}

/** Atomically claim all currently pending entries for one topic. */
export function claimEvalBatch(db: DatabaseSync, topic: GitHubTopic): EvalBatch | null {
  const [repository, type, number] = topicValues(topic);
  return transaction(db, () => {
    if (db.prepare("SELECT 1 FROM eval_batches WHERE repository = ? AND topic_type = ? AND topic_number = ? AND status = 'in_flight'").get(repository, type, number)) return null;
    if (!db.prepare("SELECT 1 FROM eval_entries WHERE repository = ? AND topic_type = ? AND topic_number = ? AND batch_id IS NULL LIMIT 1").get(repository, type, number)) return null;
    const id = randomUUID();
    db.prepare("INSERT INTO eval_batches (id, repository, topic_type, topic_number, status) VALUES (?, ?, ?, ?, 'in_flight')").run(id, repository, type, number);
    db.prepare("UPDATE eval_entries SET batch_id = ? WHERE repository = ? AND topic_type = ? AND topic_number = ? AND batch_id IS NULL").run(id, repository, type, number);
    return getEvalBatch(db, id);
  });
}

/** Idempotently finish exactly the supplied batch. */
export function completeEvalBatch(db: DatabaseSync, id: string): boolean {
  return transaction(db, () => db.prepare("UPDATE eval_batches SET status = 'completed' WHERE id = ? AND status = 'in_flight'").run(id).changes === 1);
}
export function findEvalBatchByEvent(db: DatabaseSync, eventId: string): EvalBatch | null {
  const canonical = resolveIntakeEventId(db, eventId);
  if (!canonical) return null;
  const row = db.prepare("SELECT batch_id FROM eval_entries WHERE event_id = ?").get(canonical);
  return row?.batch_id ? getEvalBatch(db, String(row.batch_id)) : null;
}
