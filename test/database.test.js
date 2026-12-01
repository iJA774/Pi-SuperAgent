import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { loadConfig, openDatabase, transaction } from "pi-superagent";

test("opens the configured directory and retains data on reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ repository: "owner/repo", stateDir: "nested/state",
    pollIntervalMs: 1, maxConcurrentWorkers: 1,
    routerModel: { provider: "p", id: "r" }, workerModel: { provider: "p", id: "w" } }));
  const { stateDir } = await loadConfig(configPath);
  let db = openDatabase(stateDir);
  db.exec("CREATE TABLE sample (value TEXT); INSERT INTO sample VALUES ('kept')");
  db.close();
  db = openDatabase(stateDir);
  assert.equal(db.prepare("SELECT value FROM sample").get().value, "kept");
  assert.deepEqual(db.prepare("SELECT version FROM schema_migrations").all().map(row => row.version), [1, 2, 3]);
  db.close();
});

test("migrations persist in order, roll back, retry, and reject newer databases", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-migrate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = { version: 1, up(db) { db.exec("CREATE TABLE items (value TEXT); INSERT INTO items VALUES ('first')"); } };
  const broken = { version: 2, up(db) { db.exec("ALTER TABLE items ADD COLUMN extra TEXT; INSERT INTO items (value) VALUES ('rolled back')"); throw new Error("intentional failure"); } };
  const second = { version: 2, up(db) { db.exec("ALTER TABLE items ADD COLUMN extra TEXT; INSERT INTO items (value, extra) VALUES ('second', 'ok')"); } };
  const third = { version: 3, up(db) { db.exec("INSERT INTO items (value, extra) VALUES ('third', 'ok')"); } };
  let db = openDatabase(dir, [first]);
  db.close();
  assert.throws(() => openDatabase(dir, [third, broken, first]), /version 2.*intentional failure/);
  db = openDatabase(dir, [first]);
  assert.deepEqual(db.prepare("SELECT value FROM items").all().map(row => row.value), ["first"]);
  assert.deepEqual(db.prepare("PRAGMA table_info(items)").all().map(row => row.name), ["value"]);
  assert.deepEqual(db.prepare("SELECT version FROM schema_migrations").all().map(row => row.version), [1]);
  db.close();
  db = openDatabase(dir, [third, second, first]);
  assert.deepEqual(db.prepare("SELECT value FROM items").all().map(row => row.value), ["first", "second", "third"]);
  assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(row => row.version), [1, 2, 3]);
  db.close();
  assert.throws(() => openDatabase(dir, [first, second]), /Incompatible.*version 3/);
  db = openDatabase(dir, [first, second, third]);
  assert.equal(db.prepare("SELECT count(*) AS count FROM items").get().count, 3);
  db.close();
});

test("transactions commit and roll back without poisoning the connection", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-tx-"));
  const db = openDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec("CREATE TABLE items (value TEXT)");
  const insert = db.prepare("INSERT INTO items VALUES (?)");
  transaction(db, () => { insert.run("a"); insert.run("b"); });
  assert.throws(() => transaction(db, () => { insert.run("lost"); throw new Error("failed write"); }), /failed write/);
  transaction(db, () => insert.run("c"));
  assert.deepEqual(db.prepare("SELECT value FROM items").all().map(row => row.value), ["a", "b", "c"]);
});

test("reports state directory and database file failures with paths", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const blocked = join(dir, "file");
  writeFileSync(blocked, "occupied");
  assert.throws(() => openDatabase(blocked), error => error.message.includes(blocked) && /EEXIST|ENOTDIR/.test(error.message));
  const dbDir = join(dir, "state");
  const dbFile = join(dbDir, "superagent.sqlite");
  mkdirSync(dbFile, { recursive: true });
  assert.throws(() => openDatabase(dbDir), error => error.message.includes(dbFile) && /open|unable/i.test(error.message));
  const corruptDir = join(dir, "corrupt");
  mkdirSync(corruptDir);
  const corruptFile = join(corruptDir, "superagent.sqlite");
  writeFileSync(corruptFile, "not a database");
  assert.throws(() => openDatabase(corruptDir), error => error.message.includes(corruptFile) && /not a database/i.test(error.message));
  assert.equal(readFileSync(corruptFile, "utf8"), "not a database");
});

test("rejects a 64-bit migration version without altering stored data", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "superagent.sqlite");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES (9007199254740992); CREATE TABLE items (value TEXT); INSERT INTO items VALUES ('preserved')");
  db.close();
  assert.throws(() => openDatabase(dir, [{ version: 1, up() {} }]), /Incompatible database migration version 9007199254740992/);
  const check = new DatabaseSync(file);
  const versions = check.prepare("SELECT version FROM schema_migrations");
  versions.setReadBigInts(true);
  assert.equal(versions.get().version, 9007199254740992n);
  assert.equal(check.prepare("SELECT value FROM items").get().value, "preserved");
  check.close();
});
