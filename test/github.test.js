import assert from "node:assert/strict";
import { test } from "node:test";
import { readGitHubPages } from "pi-superagent";

const config = { repository: "octocat/Hello-World" };
const base = "repos/octocat/Hello-World/issues";
const nextIssues = `https://api.github.com/${base}?state=all&per_page=100&page=2`;
const nextComments = `https://api.github.com/${base}/comments?per_page=100&page=2`;
const response = (data, next) => `HTTP/2.0 200 OK\r\n${next ? `Link: <${next}>; rel="next", <${next}>; rel="last"\r\n` : ""}Content-Type: application/json\r\n\r\n${JSON.stringify(data)}`;
const issue = (number, extra = {}) => ({ node_id: `issue-${number}`, number, user: { login: "author" }, body: "**body**", updated_at: "2026-01-01T00:00:00Z", ...extra });
const comment = (id, parent, extra = {}) => ({ node_id: `comment-${id}`, id, issue_url: `https://api.github.com/${base}/${parent}`, html_url: `https://github.com/octocat/Hello-World/issues/${parent}#issuecomment-${id}`, user: { login: "writer" }, body: "original", updated_at: "2026-01-01T00:00:00Z", ...extra });
function fixtures(edited = false) {
  return new Map([
    [`${base}?state=all&per_page=100`, response([issue(1, { state: "open" }), issue(2, { pull_request: {} })], nextIssues)],
    [new URL(nextIssues).pathname.slice(1) + new URL(nextIssues).search, response([issue(3, { state: "closed", user: null, body: null })])],
    [`${base}/comments?per_page=100`, response([comment(10, 1)], nextComments)],
    [new URL(nextComments).pathname.slice(1) + new URL(nextComments).search, response([comment(11, 42, edited ? { body: "edited", updated_at: "2026-02-01T00:00:00Z" } : {})])],
    [`${base}/1`, response(issue(1))],
    [`${base}/42`, response(issue(42, { pull_request: { url: "https://api.github.com/repos/octocat/Hello-World/pulls/42" } }))],
  ]);
}
async function collect(run) { const pages = []; for await (const page of readGitHubPages(config, run)) pages.push(page); return pages; }
function runner(map, calls = []) { return async args => {
  calls.push(args);
  assert.deepEqual(args.slice(0, -1), ["api", "--hostname", "github.com", "--include", "--method", "GET", "--header", "Accept: application/vnd.github.raw+json"]);
  const result = map.get(args.at(-1));
  if (result === undefined) throw new Error(`unexpected endpoint ${args.at(-1)}`);
  return result;
}; }

test("reads pages from the configured repository and classifies comment parents", async () => {
  const calls = [];
  const pages = await collect(runner(fixtures(), calls));
  assert.deepEqual(pages.map(page => [page.operation, page.records.map(r => r.platformId)]), [
    ["issues", ["issue-1"]], ["issues", ["issue-3"]], ["comments", ["comment-10"]], ["comments", ["comment-11"]],
  ]);
  assert.deepEqual(pages[2].records[0].topic, { repository: config.repository, type: "issue", number: 1 });
  assert.deepEqual(pages[3].records[0].topic, { repository: config.repository, type: "pull_request", number: 42 });
  assert.equal(pages[0].records[0].body, "**body**");
  assert.equal(pages[1].records[0].author, null);
  assert.equal(pages[1].records[0].body, null);
  assert.equal(pages[3].records[0].author, "writer");
  assert.equal(calls.length, 6);
  const revised = await collect(runner(fixtures(true)));
  assert.equal(revised[3].records[0].platformId, pages[3].records[0].platformId);
  assert.deepEqual(revised[3].records[0].topic, pages[3].records[0].topic);
  assert.equal(revised[3].records[0].body, "edited");
  assert.notEqual(revised[3].records[0].updatedAt, pages[3].records[0].updatedAt);
});

test("handles empty pages and reports CLI and response failures", async () => {
  const empty = new Map([[`${base}?state=all&per_page=100`, response([])], [`${base}/comments?per_page=100`, response([])]]);
  assert.deepEqual((await collect(runner(empty))).map(page => page.records), [[], []]);
  for (const failure of [async () => { throw new Error("spawn ENOENT"); }, async () => { throw new Error("exit 1: denied"); }, async () => "not HTTP", async () => "HTTP/2 200 OK\r\n\r\n{}", async () => "HTTP/2 200 OK\r\n\r\nnot-json"]) {
    await assert.rejects(collect(failure), /GitHub issues read for octocat\/Hello-World failed/);
  }
  const pages = readGitHubPages(config, runner(new Map([[`${base}?state=all&per_page=100`, response([issue(1)], nextIssues)]])));
  assert.equal((await pages.next()).value.records.length, 1);
  await assert.rejects(pages.next(), /GitHub issues read for octocat\/Hello-World failed/);
});
