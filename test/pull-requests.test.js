import assert from "node:assert/strict";
import { test } from "node:test";
import { readPullRequestPages } from "pi-superagent";

const config = { repository: "octocat/Hello-World" };
const base = "repos/octocat/Hello-World/pulls";
const prs = `${base}?state=all&per_page=100`;
const comments = `${base}/comments?per_page=100`;
const secondPR = `repositories/12/pulls?state=all&per_page=100&page=2`;
const secondReview = `repositories/12/pulls/comments?per_page=100&page=2`;
const response = (body, next) => `HTTP/2.0 200 OK\r\n${next ? `Link: <https://api.github.com/${next}>; rel="next"\r\n` : ""}Content-Type: application/json\r\n\r\n${JSON.stringify(body)}`;
const pr = (n, extra = {}) => ({ number: n, node_id: `pr-${n}`, state: "open", merged_at: null, closed_at: null, updated_at: "2026-01-01T00:00:00Z", html_url: `https://github.com/octocat/Hello-World/pull/${n}`, ...extra });
const review = (id, parent, pull = 1) => ({ id, node_id: `review-${id}`, pull_request_url: `https://api.github.com/${base}/${pull}`, user: { login: "reviewer" }, body: `**${id}**`, updated_at: "2026-01-02T00:00:00Z", html_url: `https://github.com/octocat/Hello-World/pull/${pull}#discussion_r${id}`, ...(parent === null ? {} : { in_reply_to_id: parent }) });
function fixture(merged = false) { return new Map([
  [prs, response([pr(1, merged ? { state: "closed", merged_at: "2026-02-02T00:00:00Z", closed_at: "2026-02-02T00:00:00Z", updated_at: "2026-02-02T00:00:00Z" } : {}), pr(2, { state: "closed", closed_at: "2026-01-04T00:00:00Z" })], secondPR)],
  [secondPR, response([pr(3, { state: "closed", merged_at: "2026-01-05T00:00:00Z", closed_at: "2026-01-05T00:00:00Z" })])],
  [comments, response([review(12, 11), review(13, 10)], secondReview)],
  [secondReview, response([review(10, null), review(11, 10)])],
]); }
const runner = map => async args => {
  assert.deepEqual(args.slice(0, -1), ["api", "--hostname", "github.com", "--include", "--method", "GET", "--header", "Accept: application/vnd.github.raw+json"]);
  if (!map.has(args.at(-1))) throw new Error(`unexpected endpoint: ${args.at(-1)}`);
  return map.get(args.at(-1));
};
async function read(map) { const pages = []; for await (const page of readPullRequestPages(config, runner(map))) pages.push(page); return pages; }

test("retains PR lifecycle and resolves review roots across pages", async () => {
  const pages = await read(fixture());
  assert.deepEqual(pages.map(p => [p.operation, p.records.length]), [["pull_requests", 2], ["pull_requests", 1], ["review_comments", 2], ["review_comments", 2]]);
  const prsOut = pages.slice(0, 2).flatMap(p => p.records);
  assert.deepEqual(prsOut.map(p => p.status), ["open", "closed", "merged"]);
  assert.equal(prsOut[2].mergedAt, "2026-01-05T00:00:00Z");
  assert.equal(prsOut[1].closedAt, "2026-01-04T00:00:00Z");
  const out = pages.slice(2).flatMap(p => p.records);
  assert.deepEqual(out.map(r => r.commentId), [12, 13, 10, 11]);
  assert.deepEqual(out.map(r => r.replyTargetId), [10, 10, 10, 10]);
  assert.deepEqual(out.map(r => r.threadId), [10, 10, 10, 10]);
  assert.deepEqual(out.map(r => r.inReplyToId), [11, 10, null, 10]);
  assert.equal(out[0].platformId, "review-12");
  assert.equal(out[0].body, "**12**");
  assert.equal(out[0].author, "reviewer");
  assert.equal(out[0].topic.number, 1);
  assert.match(out[0].url, /discussion_r12$/);
  const updated = (await read(fixture(true)))[0].records[0];
  assert.equal(updated.platformId, prsOut[0].platformId);
  assert.deepEqual(updated.topic, prsOut[0].topic);
  assert.equal(updated.status, "merged");
  assert.notEqual(updated.updatedAt, prsOut[0].updatedAt);
});

test("rejects missing, cyclic and cross-PR parents", async () => {
  for (const reviews of [[review(1, 999)], [review(1, 2), review(2, 1)], [review(1, 2, 1), review(2, null, 2)]]) {
    const map = new Map([[prs, response([])], [comments, response(reviews)]]);
    await assert.rejects(read(map), /GitHub review_comments read for octocat\/Hello-World failed.*(parent|cyclic)/);
  }
});

test("returns empty pages and exposes CLI and later-page failures", async () => {
  const empty = new Map([[prs, response([])], [comments, response([])]]);
  assert.deepEqual((await read(empty)).map(p => p.records), [[], []]);
  await assert.rejects(readPullRequestPages(config, async () => { throw new Error("spawn ENOENT"); }).next(), /GitHub pull_requests read for octocat\/Hello-World failed/);
  const map = new Map([[prs, response([])], [comments, response([review(1, null)], secondReview)]]);
  const iter = readPullRequestPages(config, runner(map));
  assert.equal((await iter.next()).value.operation, "pull_requests");
  await assert.rejects(iter.next(), /GitHub review_comments read for octocat\/Hello-World failed/);
});
