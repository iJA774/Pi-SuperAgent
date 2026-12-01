import type { Migration } from "./database.js";

export const intakeMigration: Migration = { version: 1, up(db) {
  db.exec(`CREATE TABLE intake_events (id TEXT PRIMARY KEY, repository TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE intake_associations (repository TEXT NOT NULL, pr_number INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(repository, pr_number, sha));
    CREATE TABLE intake_progress (repository TEXT NOT NULL, source TEXT NOT NULL, sha TEXT NOT NULL, pages INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(repository, source, sha));`);
} };
