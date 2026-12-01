import assert from "node:assert/strict";
import { test } from "node:test";
import { readCheckRunPages, readPullRequestPages } from "pi-superagent";

const repository = "octocat/Hello-World";
const config = { repository };
const a = "a".repeat(40), b = "b".repeat(40);
const endpoint = sha => `repos/${repository}/commits/${sha}/check-runs?filter=all&per_page=100`;
const page2 = sha => `repositories/123/commits/${sha}/check-runs?filter=all&per_page=100&page=2`;
const response = (runs, next) => `HTTP/2.0 200 OK\r\n${next ? `Link: <https://api.github.com/${next}>; rel="next"\r\n` : ""}Content-Type: application/json\r\n\r\n${JSON.stringify({ total_count: runs.length, check_runs: runs })}`;
const check = (id, sha, extra = {}) => ({ id, head_sha: sha, status: "in_progress", conclusion: null, started_at: "2026-01-01T00:00:00Z", completed_at: null, details_url: null, html_url: `https://github.com/example/runs/${id}`, pull_requests: [], ...extra });
const associations = [{ repository, pullRequestNumber: 1, sha: a }, { repository, pullRequestNumber: 2, sha: a }, { repository, pullRequestNumber: 1, sha: b }, { repository: "other/repo", pullRequestNumber: 9, sha: a }];
const runner = map => async args => {
  assert.deepEqual(args.slice(0, -1), ["api", "--hostname", "github.com", "--include", "--method", "GET", "--header", "Accept: application/vnd.github.raw+json"]);
  if (!map.has(args.at(-1))) throw new Error(`missing ${args.at(-1)}`);
  return map.get(args.at(-1));
};
async function read(sha, map, links = associations) { const result = []; for await (const page of readCheckRunPages(config, sha, links, runner(map))) result.push(page); return result; }

test("reads two pages with evidence-based PR topics and stable state versions", async () => {
  const map = new Map([[endpoint(a), response([check(10, a)], page2(a))], [page2(a), response([check(11, a, { details_url: "https://example.com/log" }), check(99, b)])]]);
  const pages = await read(a, map);
  assert.deepEqual(pages.map(p => [p.operation, p.records.map(r => r.runId)]), [["check_runs", [10, 10]], ["check_runs", [11, 11]]]);
  assert.deepEqual(pages[0].records.map(r => r.topic.number), [1, 2]);
  assert.equal(pages[0].records[0].headSha, a);
  assert.equal(pages[0].records[0].url, "https://github.com/example/runs/10");
  assert.equal(pages[1].records[0].url, "https://example.com/log");
  assert.equal(pages[0].records[0].version, (await read(a, map))[0].records[0].version);
  const completed = new Map([[endpoint(a), response([check(10, a, { status: "completed", conclusion: "failure", completed_at: "2026-01-01T00:02:00Z", html_url: null })])]]);
  const event = (await read(a, completed))[0].records[0];
  assert.equal(event.runId, pages[0].records[0].runId);
  assert.deepEqual(event.topic, pages[0].records[0].topic);
  assert.notEqual(event.version, pages[0].records[0].version);
  assert.equal(event.conclusion, "failure");
  assert.equal(event.startedAt, "2026-01-01T00:00:00Z");
  assert.equal(event.completedAt, "2026-01-01T00:02:00Z");
  assert.equal(event.url, null);
  assert.equal((await read(a, map, []))[0].records.length, 0);
  const bEvent = (await read(b, new Map([[endpoint(b), response([check(12, b)])]])))[0].records[0];
  assert.equal(bEvent.headSha, b);
  assert.equal(bEvent.topic.number, 1);
  assert.equal(event.headSha, a);
});

test("PR reading exposes current SHA for the check association", async () => {
  const prEndpoint = `repos/${repository}/pulls?state=all&per_page=100`;
  const payload = [{ node_id: "pr", number: 1, state: "open", merged_at: null, closed_at: null, updated_at: "2026-01-01T00:00:00Z", html_url: "https://github.com/example/pull/1", head: { sha: b } }];
  const http = `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(payload)}`;
  const first = await readPullRequestPages(config, runner(new Map([[prEndpoint, http]]))).next();
  const pr = first.value.records[0];
  assert.equal(pr.headSha, b);
  const links = [{ repository: pr.topic.repository, pullRequestNumber: pr.topic.number, sha: pr.headSha }];
  const event = (await read(b, new Map([[endpoint(b), response([check(1, b)])]]), links))[0].records[0];
  assert.equal(event.topic.number, 1);
});

test("handles empty responses and reports malformed or failed pages with SHA", async () => {
  assert.deepEqual((await read(a, new Map([[endpoint(a), response([])]])))[0].records, []);
  const invalid = new Map([[endpoint(a), "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{}"]]);
  await assert.rejects(read(a, invalid), error => error.message.includes(repository) && error.message.includes(a) && /check_runs/.test(error.message));
  const it = readCheckRunPages(config, a, associations, runner(new Map([[endpoint(a), response([], page2(a))]])));
  await it.next();
  await assert.rejects(it.next(), error => error.message.includes(repository) && error.message.includes(a) && /check_runs/.test(error.message));
  await assert.rejects(readCheckRunPages(config, "branch", associations).next(), /full SHA/);
});
