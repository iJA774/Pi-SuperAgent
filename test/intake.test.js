import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase, scanIntakeSource, getIntakeProgress, listIntakeEvents, listPullRequestAssociations, resolveIntakeEventId } from "pi-superagent";

const repository = "octocat/project", config = { repository }, base = `repos/${repository}`;
const shaA = "a".repeat(40), shaB = "b".repeat(40);
const issueUrl = `${base}/issues?state=all&per_page=100`;
const commentUrl = `${base}/issues/comments?per_page=100`;
const prUrl = `${base}/pulls?state=all&per_page=100`;
const reviewUrl = `${base}/pulls/comments?per_page=100`;
const checkUrl = sha => `${base}/commits/${sha}/check-runs?filter=all&per_page=100`;
const next = "repositories/12/issues?page=2";
const response = (body, nextPath) => `HTTP/2.0 200 OK\r\n${nextPath ? `Link: <https://api.github.com/${nextPath}>; rel="next"\r\n` : ""}Content-Type: application/json\r\n\r\n${JSON.stringify(body)}`;
const issue = n => ({ number: n, node_id: `issue-${n}`, user: { login: "a" }, body: `body ${n}`, updated_at: "2026-01-01T00:00:00Z" });
const pr = (n, sha) => ({ number: n, node_id: `pr-${n}`, state: "open", user: null, head: { sha }, merged_at: null, closed_at: null, updated_at: sha === shaA ? "2026-01-01" : "2026-01-02", html_url: `https://github.com/${repository}/pull/${n}` });
const review = (id, parent) => ({ id, node_id: `review-${id}`, pull_request_url: `https://api.github.com/${base}/pulls/1`, user: { login: "a" }, body: "text", updated_at: "2026-01-01", html_url: "https://github.com/x", ...(parent ? { in_reply_to_id: parent } : {}) });
const run = map => async args => { if (!map.has(args.at(-1))) throw new Error(`missing ${args.at(-1)}`); return map.get(args.at(-1)); };
function temp(t) { const dir = mkdtempSync(join(tmpdir(), "intake-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }

test("upgrades a previous database and transactionally rolls back a failing page", async t => {
  const dir = temp(t);
  let db = openDatabase(dir, []);
  db.exec("CREATE TABLE old_data (value TEXT); INSERT INTO old_data VALUES ('kept')"); db.close();
  db = openDatabase(dir);
  assert.equal(db.prepare("SELECT value FROM old_data").get().value, "kept");
  const nextPr = "repositories/12/pulls?page=2";
  const map = new Map([[prUrl, response([pr(1, shaA)], nextPr)], [nextPr, response([pr(2, shaB)])]]);
  db.exec("CREATE TRIGGER fail_second BEFORE INSERT ON intake_associations WHEN NEW.pr_number = 2 BEGIN SELECT RAISE(ABORT, 'injected'); END");
  await assert.rejects(scanIntakeSource(db, config, "pull_requests", { run: run(map) }), /injected/);
  assert.equal(listIntakeEvents(db, repository).length, 1);
  assert.equal(listPullRequestAssociations(db, repository, shaB).length, 0);
  assert.deepEqual(getIntakeProgress(db, repository, "pull_requests"), { pages: 1, complete: false });
  db.exec("DROP TRIGGER fail_second"); db.close(); db = openDatabase(dir);
  await scanIntakeSource(db, config, "pull_requests", { run: run(map) });
  assert.equal(listIntakeEvents(db, repository).length, 2);
  assert.equal(listPullRequestAssociations(db, repository, shaB)[0].pullRequestNumber, 2);
  assert.deepEqual(getIntakeProgress(db, repository, "pull_requests"), { pages: 2, complete: true });
  db.close();
});

test("replays moving pages after a failure and retains edits without duplicates", async t => {
  const dir = temp(t); let db = openDatabase(dir);
  await assert.rejects(scanIntakeSource(db, config, "issues", { run: run(new Map([[issueUrl, response([issue(1)], next)]])) }), /issues/);
  assert.equal(listIntakeEvents(db, repository).length, 1); db.close(); db = openDatabase(dir);
  const shifted = new Map([[issueUrl, response([issue(2), issue(1)], next)], [next, response([issue(3)])]]);
  await scanIntakeSource(db, config, "issues", { run: run(shifted) });
  assert.equal(listIntakeEvents(db, repository).length, 3);
  const parent = `${base}/issues/1`;
  const comment = body => ({ node_id: "comment-1", user: { login: "a" }, body, updated_at: body, issue_url: `https://api.github.com/${parent}` });
  for (const body of ["old", "new", "old", "new"]) {
    await scanIntakeSource(db, config, "comments", { run: run(new Map([[commentUrl, response([comment(body)])], [parent, response(issue(1))]])) });
  }
  assert.deepEqual(listIntakeEvents(db, repository).filter(e => e.source === "comments").map(e => e.record.body), ["old", "new"]);
  assert.deepEqual(getIntakeProgress(db, repository, "issues"), { pages: 2, complete: true });
  assert.equal(getIntakeProgress(db, repository, "review_comments"), null);
  db.close();
});

test("retains PR SHA history and two target topics for a check run", async t => {
  const dir = temp(t); let db = openDatabase(dir);
  for (const sha of [shaA, shaB]) await scanIntakeSource(db, config, "pull_requests", { run: run(new Map([[prUrl, response([pr(1, sha), pr(2, sha)])]])) });
  db.close(); db = openDatabase(dir);
  assert.equal(listPullRequestAssociations(db, repository, shaA).length, 2);
  assert.equal(listPullRequestAssociations(db, repository, shaB).length, 2);
  const check = { id: 7, head_sha: shaA, status: "completed", conclusion: "failure", started_at: "2026-01-01", completed_at: "2026-01-02", details_url: null, html_url: null };
  const map = new Map([[checkUrl(shaA), response({ check_runs: [check] })]]);
  for (let i = 0; i < 2; i++) await scanIntakeSource(db, config, "check_runs", { sha: shaA, run: run(map) });
  const checks = listIntakeEvents(db, repository).filter(e => e.source === "check_runs");
  assert.deepEqual(checks.map(e => e.record.topic.number), [1, 2]);
  assert.ok(checks.every(e => e.record.headSha === shaA));
  assert.deepEqual(getIntakeProgress(db, repository, "check_runs", shaA), { pages: 1, complete: true });
  assert.equal(getIntakeProgress(db, repository, "check_runs", shaB), null);
  const before = { ...check, status: "in_progress", conclusion: null, completed_at: null };
  await scanIntakeSource(db, config, "check_runs", { sha: shaA, run: run(new Map([[checkUrl(shaA), response({ check_runs: [before] })]])) });
  assert.equal(listIntakeEvents(db, repository).filter(e => e.source === "check_runs").length, 4);
  await scanIntakeSource(db, config, "check_runs", { sha: shaB, run: run(new Map([[checkUrl(shaB), response({ check_runs: [] })]])) });
  assert.deepEqual(getIntakeProgress(db, repository, "check_runs", shaB), { pages: 1, complete: true });
  assert.deepEqual(getIntakeProgress(db, repository, "check_runs", shaA), { pages: 1, complete: true });
  db.close(); db = openDatabase(dir);
  assert.equal(listIntakeEvents(db, repository).filter(e => e.source === "check_runs").length, 4);
  assert.deepEqual(getIntakeProgress(db, repository, "check_runs", shaB), { pages: 1, complete: true });
  db.close();
});

test("review prefetch fails before page commits and replays after restart", async t => {
  const dir = temp(t); let db = openDatabase(dir); const reviewNext = "repositories/12/pulls/comments?page=2";
  const first = new Map([[reviewUrl, response([review(2, 1)], reviewNext)]]);
  await assert.rejects(scanIntakeSource(db, config, "review_comments", { run: run(first) }), /review_comments/);
  assert.equal(listIntakeEvents(db, repository).length, 0);
  assert.deepEqual(getIntakeProgress(db, repository, "review_comments"), { pages: 0, complete: false });
  db.close(); db = openDatabase(dir);
  first.set(reviewNext, response([review(1, null)]));
  await scanIntakeSource(db, config, "review_comments", { run: run(first) });
  assert.equal(listIntakeEvents(db, repository).length, 2);
  assert.deepEqual(getIntakeProgress(db, repository, "review_comments"), { pages: 2, complete: true });
  db.close();
});

test("canonical repository casing replays old IDs without duplication after migration", async t => {
  const dir = temp(t); let db = openDatabase(dir, []);
  db.exec(`CREATE TABLE intake_events (id TEXT PRIMARY KEY, repository TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE intake_associations (repository TEXT NOT NULL, pr_number INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(repository, pr_number, sha));
    CREATE TABLE intake_progress (repository TEXT NOT NULL, source TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(repository, source, sha));
    INSERT INTO schema_migrations VALUES (1)`);
  const old = { platformId: "issue-1", type: "issue", author: "a", body: "body 1", updatedAt: "2026-01-01T00:00:00Z", topic: { repository: "Octocat/Project", type: "issue", number: 1 } };
  db.prepare("INSERT INTO intake_events VALUES (?, ?, ?, ?)").run("old-id", repository, "issues", JSON.stringify(old));
  db.close(); db = openDatabase(dir);
  for (const repo of ["Octocat/Project", "octocat/project"]) {
    await scanIntakeSource(db, { repository: repo }, "issues", { run: async () => response([issue(1)]) });
  }
  const events = listIntakeEvents(db, repository);
  assert.equal(events.length, 1);
  assert.equal(events[0].id, "old-id");
  db.close();
});

test("v1 duplicate history has one canonical event per version and retains old IDs", async t => {
  const dir = temp(t); let db = openDatabase(dir, []);
  db.exec(`CREATE TABLE intake_events (id TEXT PRIMARY KEY, repository TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE intake_associations (repository TEXT NOT NULL, pr_number INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(repository, pr_number, sha));
    CREATE TABLE intake_progress (repository TEXT NOT NULL, source TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(repository, source, sha));
    INSERT INTO schema_migrations VALUES (1)`);
  const records = [["Octocat/Project", "body 1"], ["octocat/project", "body 1"], ["octocat/project", "edited"]].map(([repo, body]) => ({ platformId: "issue-1", type: "issue", author: "a", body, updatedAt: "2026-01-01T00:00:00Z", topic: { repository: repo, type: "issue", number: 1 } }));
  const ids = records.map(item => {
    const payload = JSON.stringify(item);
    const id = createHash("sha256").update(JSON.stringify(["issues", repository, item.platformId, item.updatedAt, item.topic.type, item.topic.number, payload])).digest("hex");
    db.prepare("INSERT INTO intake_events VALUES (?, ?, ?, ?)").run(id, repository, "issues", payload);
    return id;
  });
  db.close(); db = openDatabase(dir);
  for (let attempt = 0; attempt < 2; attempt++) {
    const events = listIntakeEvents(db, repository);
    assert.deepEqual(events.map(e => e.id), [ids[0], ids[2]]);
    assert.deepEqual(events.map(e => e.record.body), ["body 1", "edited"]);
    assert.equal(resolveIntakeEventId(db, ids[0]), ids[0]);
    assert.equal(resolveIntakeEventId(db, ids[1]), ids[0]);
    assert.equal(resolveIntakeEventId(db, ids[2]), ids[2]);
    assert.equal(resolveIntakeEventId(db, "missing"), null);
    assert.equal(db.prepare("SELECT count(*) AS count FROM intake_events").get().count, 3);
    await scanIntakeSource(db, { repository: "octocat/project" }, "issues", { run: async () => response([issue(1)]) });
    db.close(); db = openDatabase(dir);
  }
  db.close();
});

test("newer scan supersedes old progress across database connections and can recover", async t => {
  const dir = temp(t), db1 = openDatabase(dir), db2 = openDatabase(dir);
  let releaseOld, releaseNew, oldWaiting, newWaiting;
  const oldReady = new Promise(resolve => { oldWaiting = resolve; });
  const newReady = new Promise(resolve => { newWaiting = resolve; });
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  const newGate = new Promise(resolve => { releaseNew = resolve; });
  const oldRun = async args => {
    if (args.at(-1) === issueUrl) return response([issue(1)], next);
    oldWaiting(); await oldGate; return response([issue(2)]);
  };
  const newRun = async () => { newWaiting(); await newGate; throw new Error("new scan fails"); };
  const older = scanIntakeSource(db1, config, "issues", { run: oldRun });
  await oldReady;
  const newer = scanIntakeSource(db2, config, "issues", { run: newRun });
  await newReady;
  assert.deepEqual(getIntakeProgress(db1, repository, "issues"), { pages: 0, complete: false });
  releaseOld();
  await assert.rejects(older, /superseded/);
  assert.deepEqual(getIntakeProgress(db2, repository, "issues"), { pages: 0, complete: false });
  releaseNew(); await assert.rejects(newer, /new scan fails/);
  assert.deepEqual(getIntakeProgress(db1, repository, "issues"), { pages: 0, complete: false });
  assert.equal(listIntakeEvents(db1, repository).length, 1);
  db1.close(); db2.close();
  const recovered = openDatabase(dir);
  await scanIntakeSource(recovered, config, "issues", { run: run(new Map([[issueUrl, response([issue(1), issue(2)])]])) });
  assert.deepEqual(getIntakeProgress(recovered, repository, "issues"), { pages: 1, complete: true });
  assert.equal(listIntakeEvents(recovered, repository).length, 2);
  recovered.close();
});
