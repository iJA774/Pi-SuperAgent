import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase, scanIntakeSource, listIntakeEvents, decideAdmission, enqueueEval, listPendingEvals, claimEvalBatch, getEvalBatch, completeEvalBatch, findEvalBatchByEvent } from "pi-superagent";

const repository = "Team/Repo", config = { repository }, topic = { repository, type: "issue", number: 1 };
const policy = { version: "v1", explicitRequesters: ["alice"], rules: [{ id: "issue-rule", enabled: true, source: "issues" }], grants: [] };
const response = items => `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(items)}`;
const issue = (number, body, node_id = `issue-${number}`) => ({ number, node_id, body, user: { login: "alice" }, updated_at: body });
function temp(t) { const dir = mkdtempSync(join(tmpdir(), "queue-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
async function receive(db, items) { await scanIntakeSource(db, config, "issues", { run: async () => response(items) }); return listIntakeEvents(db, repository); }
const decision = event => decideAdmission(event, repository, "bot", policy);

test("migrates old intake and preserves events, rejecting unknown and mismatched decisions", async t => {
  const dir = temp(t); let db = openDatabase(dir);
  const [event] = await receive(db, [issue(1, "@bot hello")]);
  db.exec("DROP TABLE eval_entries; DROP TABLE eval_batches; DELETE FROM schema_migrations WHERE version = 3"); db.close();
  db = openDatabase(dir);
  assert.equal(listIntakeEvents(db, repository)[0].id, event.id);
  assert.equal(enqueueEval(db, event, { ...decision(event), eventId: "wrong" }), false);
  assert.equal(enqueueEval(db, { ...event, id: "unknown" }, { ...decision(event), eventId: "unknown" }), false);
  assert.equal(enqueueEval(db, { ...event, record: { ...event.record, body: "forged" } }, decision(event)), false);
  assert.equal(enqueueEval(db, event, { ...decision(event), decision: "ignore" }), false);
  assert.deepEqual(listPendingEvals(db, topic), []);
  assert.equal(enqueueEval(db, event, decision(event)), true);
  assert.equal(enqueueEval(db, event, decision(event)), false);
  db.close();
});

test("claims atomically, isolates topics and preserves later arrivals and completion", async t => {
  const dir = temp(t); let db = openDatabase(dir); let other = openDatabase(dir);
  const events = await receive(db, [issue(1, "@bot first", "i1"), issue(2, "ordinary", "i2")]);
  for (const event of events) assert.equal(enqueueEval(db, event, decision(event)), true);
  db.exec("CREATE TRIGGER fail_claim BEFORE UPDATE OF batch_id ON eval_entries BEGIN SELECT RAISE(ABORT, 'claim failed'); END");
  assert.throws(() => claimEvalBatch(db, topic), /claim failed/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM eval_batches").get().n, 0);
  assert.equal(listPendingEvals(db, topic).length, 1);
  db.exec("DROP TRIGGER fail_claim");
  db.exec("BEGIN IMMEDIATE");
  assert.throws(() => claimEvalBatch(other, topic), /busy|locked/i);
  db.exec("ROLLBACK");
  const a = claimEvalBatch(db, topic);
  assert.equal(a.members.length, 1);
  assert.throws(() => other.prepare("INSERT INTO eval_batches VALUES (?, ?, ?, ?, 'in_flight')").run("duplicate", "team/repo", "issue", 1), /UNIQUE/i);
  assert.equal(enqueueEval(db, events[0], decision(events[0])), false);
  assert.equal(claimEvalBatch(other, { ...topic, repository: "team/repo" }), null);
  const otherBatch = claimEvalBatch(other, { ...topic, number: 2 });
  assert.equal(otherBatch.members[0].admission.ruleId, "issue-rule");
  const all = await receive(db, [issue(1, "@bot second", "i1"), issue(1, "@bot third", "i3")]);
  for (const event of all.filter(e => ["@bot second", "@bot third"].includes(e.record.body))) assert.equal(enqueueEval(db, event, decision(event)), true);
  assert.equal(getEvalBatch(db, a.id).members.length, 1);
  assert.equal(claimEvalBatch(other, topic), null);
  const pendingIds = listPendingEvals(db, topic).map(item => item.eventId);
  db.close(); other.close(); db = openDatabase(dir); other = openDatabase(dir);
  assert.equal(getEvalBatch(db, a.id).status, "in_flight");
  assert.deepEqual(listPendingEvals(db, topic).map(item => item.eventId), pendingIds);
  assert.equal(claimEvalBatch(other, topic), null);
  assert.equal(completeEvalBatch(db, a.id), true);
  const b = claimEvalBatch(other, topic);
  assert.deepEqual(b.members.map(item => item.eventId), pendingIds);
  assert.equal(completeEvalBatch(db, a.id), false);
  assert.equal(getEvalBatch(db, b.id).status, "in_flight");
  assert.deepEqual(getEvalBatch(db, b.id).members.map(item => item.eventId), pendingIds);
  assert.equal(findEvalBatchByEvent(db, pendingIds[0]).id, b.id);
  assert.equal(enqueueEval(db, events[0], decision(events[0])), false);
  assert.equal(completeEvalBatch(db, b.id), true);
  assert.equal(claimEvalBatch(db, topic), null);
  db.close(); other.close();
});

test("real older alias and canonical ID refer to one queue item", async t => {
  const dir = temp(t); let db = openDatabase(dir, []);
  db.exec(`CREATE TABLE intake_events (id TEXT PRIMARY KEY, repository TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE intake_associations (repository TEXT NOT NULL, pr_number INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(repository, pr_number, sha));
    CREATE TABLE intake_progress (repository TEXT NOT NULL, source TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(repository, source, sha));
    INSERT INTO schema_migrations VALUES (1)`);
  const versions = ["Team/Repo", "team/repo"].map(repo => ({ type: "issue", platformId: "old", author: "alice", body: "@bot", updatedAt: "v1", topic: { repository: repo, type: "issue", number: 1 } }));
  const ids = versions.map(record => { const payload = JSON.stringify(record); const id = createHash("sha256").update(payload).digest("hex"); db.prepare("INSERT INTO intake_events VALUES (?, ?, ?, ?)").run(id, "team/repo", "issues", payload); return id; });
  db.close(); db = openDatabase(dir);
  const canonical = listIntakeEvents(db, repository)[0];
  const alias = { id: ids[1], source: "issues", record: versions[1] };
  assert.equal(enqueueEval(db, alias, decision(alias)), true);
  assert.equal(enqueueEval(db, canonical, decision(canonical)), false);
  const batch = claimEvalBatch(db, topic);
  assert.equal(batch.members[0].eventId, ids[0]);
  assert.equal(batch.members[0].admission.eventId, ids[1]);
  assert.equal(findEvalBatchByEvent(db, ids[1]).id, batch.id);
  completeEvalBatch(db, batch.id);
  assert.equal(enqueueEval(db, alias, decision(alias)), false);
  db.close();
});
