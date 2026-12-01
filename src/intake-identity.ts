import { createHash } from "node:crypto";
import type { IntakeRecord, IntakeSource } from "./intake.js";

export function eventKey(source: IntakeSource, repository: string, item: IntakeRecord): string {
  const key = repository.toLowerCase();
  const canonical = { ...item, topic: { ...item.topic, repository: key } };
  const identity = item.type === "check_run"
    ? [source, key, item.runId, item.headSha.toLowerCase(), item.version, item.topic.type, item.topic.number]
    : [source, key, item.platformId, item.updatedAt, item.topic.type, item.topic.number, JSON.stringify(canonical)];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}
