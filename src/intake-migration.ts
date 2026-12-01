import type { Migration } from "./database.js";
import { eventKey } from "./intake-identity.js";
import type { IntakeRecord, IntakeSource } from "./intake.js";

export const intakeMigration: Migration = { version: 1, up(db) {
  db.exec(`CREATE TABLE intake_events (id TEXT PRIMARY KEY, repository TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE intake_associations (repository TEXT NOT NULL, pr_number INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(repository, pr_number, sha));
    CREATE TABLE intake_progress (repository TEXT NOT NULL, source TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(repository, source, sha));`);
} };

export const intakeIdentityMigration: Migration = { version: 2, up(db) {
  db.exec("ALTER TABLE intake_progress ADD COLUMN generation INTEGER NOT NULL DEFAULT 0; CREATE TABLE intake_event_keys (key TEXT PRIMARY KEY, event_id TEXT NOT NULL)");
  const insert = db.prepare("INSERT OR IGNORE INTO intake_event_keys (key, event_id) VALUES (?, ?)");
  for (const row of db.prepare("SELECT id, repository, source, payload FROM intake_events ORDER BY rowid").all()) {
    const key = eventKey(row.source as IntakeSource, String(row.repository), JSON.parse(String(row.payload)) as IntakeRecord);
    insert.run(key, String(row.id));
  }
} };
