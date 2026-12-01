import type { Migration } from "./database.js";

export const queueMigration: Migration = { version: 3, up(db) {
  db.exec(`CREATE TABLE eval_batches (
    id TEXT PRIMARY KEY, repository TEXT NOT NULL COLLATE NOCASE, topic_type TEXT NOT NULL, topic_number INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('in_flight', 'completed'))
  );
  CREATE UNIQUE INDEX one_inflight_eval_per_topic ON eval_batches(repository, topic_type, topic_number) WHERE status = 'in_flight';
  CREATE TABLE eval_entries (
    event_id TEXT PRIMARY KEY, repository TEXT NOT NULL COLLATE NOCASE, topic_type TEXT NOT NULL, topic_number INTEGER NOT NULL,
    admission TEXT NOT NULL, batch_id TEXT REFERENCES eval_batches(id)
  );
  CREATE INDEX eval_pending_by_topic ON eval_entries(repository, topic_type, topic_number, batch_id);`);
} };
