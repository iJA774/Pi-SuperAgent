import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { intakeIdentityMigration, intakeMigration } from "./intake-migration.js";
import { queueMigration } from "./queue-migration.js";

export interface Migration {
  version: number;
  up: (db: DatabaseSync) => void;
}

const migrations: readonly Migration[] = [intakeMigration, intakeIdentityMigration, queueMigration];

/** Execute a synchronous unit of work atomically on an open connection. */
export function transaction<T>(db: DatabaseSync, work: (db: DatabaseSync) => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work(db);
    if (result !== null && (typeof result === "object" || typeof result === "function") &&
        typeof (result as { then?: unknown }).then === "function") {
      throw new TypeError("Transaction callback must be synchronous");
    }
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* Preserve the original failure. */ }
    throw error;
  }
}

/** Apply outstanding versions, committing each version independently. */
export function applyMigrations(db: DatabaseSync, available: readonly Migration[]): void {
  const ordered = [...available].sort((a, b) => a.version - b.version);
  for (let i = 0; i < ordered.length; i++) {
    if (!Number.isSafeInteger(ordered[i].version) || ordered[i].version <= 0 ||
        (i > 0 && ordered[i - 1].version === ordered[i].version)) {
      throw new Error("Migration versions must be unique positive safe integers");
    }
  }
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)");
  const supported = new Set(ordered.map(migration => BigInt(migration.version)));
  const readVersions = () => {
    const statement = db.prepare("SELECT version FROM schema_migrations ORDER BY version");
    statement.setReadBigInts(true);
    return statement.all().map(row => row.version as bigint);
  };
  const checkVersions = () => {
    const applied = readVersions();
    for (const version of applied) {
      if (!supported.has(version)) {
        throw new Error(`Incompatible database migration version ${version}; supported versions: ${ordered.map(m => m.version).join(", ") || "none"}`);
      }
    }
    if (applied.some((version, index) => ordered[index] === undefined || BigInt(ordered[index].version) !== version)) {
      throw new Error("Incompatible database migration history: applied versions are not a prefix of supported versions");
    }
  };
  checkVersions();
  for (const migration of ordered) {
    try {
      transaction(db, () => {
        checkVersions();
        if (readVersions().includes(BigInt(migration.version))) return;
        const result: unknown = migration.up(db);
        if (result !== null && (typeof result === "object" || typeof result === "function") &&
            typeof (result as { then?: unknown }).then === "function") {
          throw new TypeError("Migration callback must be synchronous");
        }
        db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(migration.version);
      });
    } catch (error) {
      throw new Error(`Migration version ${migration.version} failed: ${String(error)}`, { cause: error });
    }
  }
}

/** Open the state database. The caller owns and must close the returned connection. */
export function openDatabase(stateDir: string, available: readonly Migration[] = migrations): DatabaseSync {
  const directory = resolve(stateDir);
  const file = join(directory, "superagent.sqlite");
  try { mkdirSync(directory, { recursive: true }); }
  catch (error) { throw new Error(`Unable to create state directory ${directory}: ${String(error)}`, { cause: error }); }
  let db: DatabaseSync;
  try { db = new DatabaseSync(file); }
  catch (error) { throw new Error(`Unable to open database ${file}: ${String(error)}`, { cause: error }); }
  try { applyMigrations(db, available); }
  catch (error) {
    db.close();
    throw new Error(`Unable to initialize database ${file}: ${String(error)}`, { cause: error });
  }
  return db;
}
