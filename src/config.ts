import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export interface ModelConfig {
  provider: string;
  id: string;
}

export interface SuperAgentConfig {
  repository: string;
  stateDir: string;
  pollIntervalMs: number;
  maxConcurrentWorkers: number;
  routerModel: ModelConfig;
  workerModel: ModelConfig;
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function nonBlank(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-blank string`);
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive safe integer`);
  }
  return value;
}

function model(value: unknown, field: string): ModelConfig {
  const data = object(value, field);
  return {
    provider: nonBlank(data.provider, `${field}.provider`),
    id: nonBlank(data.id, `${field}.id`),
  };
}

/** Load and validate a local JSON configuration without creating state. */
export async function loadConfig(filePath: string): Promise<SuperAgentConfig> {
  const absolutePath = resolve(filePath);
  let contents: string;
  try {
    contents = await readFile(absolutePath, "utf8");
  } catch (error) {
    throw new Error(`Unable to read configuration ${absolutePath}: ${String(error)}`, { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid JSON in configuration ${absolutePath}: ${String(error)}`, { cause: error });
  }
  const data = object(parsed, `configuration ${absolutePath}`);
  const repository = nonBlank(data.repository, "repository");
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error("repository must have the form owner/name");
  }
  return {
    repository,
    stateDir: resolve(dirname(absolutePath), nonBlank(data.stateDir, "stateDir")),
    pollIntervalMs: positiveInteger(data.pollIntervalMs, "pollIntervalMs"),
    maxConcurrentWorkers: positiveInteger(data.maxConcurrentWorkers, "maxConcurrentWorkers"),
    routerModel: model(data.routerModel, "routerModel"),
    workerModel: model(data.workerModel, "workerModel"),
  };
}
