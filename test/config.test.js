import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { loadConfig } from "pi-superagent";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sample = join(root, "config.example.json");
const valid = {
  repository: "owner/repo", stateDir: "state", pollIntervalMs: 1000,
  maxConcurrentWorkers: 2,
  routerModel: { provider: "one", id: "router" },
  workerModel: { provider: "two", id: "worker" },
};

test("loads the bundled example and preserves separate model values", async () => {
  const result = await loadConfig(sample);
  assert.equal(result.repository, "example/project");
  assert.equal(result.stateDir, join(root, ".pi-superagent"));
  assert.equal(result.pollIntervalMs, 30000);
  assert.equal(result.maxConcurrentWorkers, 2);
  assert.deepEqual(result.routerModel, { provider: "example", id: "router-model" });
  assert.deepEqual(result.workerModel, { provider: "example", id: "worker-model" });
});

test("validates configurations and resolves paths", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  const write = (value) => writeFile(file, JSON.stringify(value));
  await write(valid);
  const before = process.cwd();
  try {
    const first = await loadConfig(file);
    process.chdir(dir);
    assert.equal((await loadConfig(file)).stateDir, first.stateDir);
    assert.equal(first.stateDir, join(dir, "state"));
  } finally { process.chdir(before); }
  await write({ ...valid, stateDir: dir });
  assert.equal((await loadConfig(file)).stateDir, dir);

  const cases = [
    ...[undefined, "", [], "owner/", "/repo", "a/b/c", "  "].map(value => ["repository", value]),
    ...[undefined, "", "  ", 1, []].map(value => ["stateDir", value]),
    ...["pollIntervalMs", "maxConcurrentWorkers"].flatMap(field =>
      [undefined, 0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1].map(value => [field, value])),
    ...["routerModel", "workerModel"].flatMap(field =>
      [undefined, null, [], "bad"].map(value => [field, value])),
  ];
  for (const [field, value] of cases) {
    await write({ ...valid, [field]: value });
    await assert.rejects(loadConfig(file), new RegExp(field));
  }
  for (const role of ["routerModel", "workerModel"]) {
    for (const member of ["provider", "id"]) {
      for (const value of [undefined, "", "  ", 3]) {
        await write({ ...valid, [role]: { ...valid[role], [member]: value } });
        await assert.rejects(loadConfig(file), new RegExp(`${role}\\.${member}`));
      }
    }
  }
  await assert.rejects(loadConfig(join(dir, "missing.json")), error =>
    error.message.includes(join(dir, "missing.json")) && /ENOENT/.test(error.message));
  await assert.rejects(loadConfig(dir), error => error.message.includes(dir) && /read|EISDIR|EPERM/i.test(error.message));
  await writeFile(file, "{ invalid");
  await assert.rejects(loadConfig(file), error => error.message.includes(file) && /JSON/.test(error.message));
  for (const value of [null, [], "string", 1]) {
    await write(value);
    await assert.rejects(loadConfig(file), error => error.message.includes(file) && /object/.test(error.message));
  }
});
