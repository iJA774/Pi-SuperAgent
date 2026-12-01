import type { SuperAgentConfig } from "./config.js";
import { createGitHubRequest, number, record, text } from "./github.js";
import type { GhRunner, GitHubTopic } from "./github.js";

export interface PullRequestRecord {
  type: "pull_request";
  platformId: string;
  topic: GitHubTopic;
  status: "open" | "closed" | "merged";
  updatedAt: string;
  url: string;
  closedAt: string | null;
  mergedAt: string | null;
  headSha: string | null;
}
export interface ReviewCommentRecord {
  type: "review_comment";
  platformId: string;
  commentId: number;
  topic: GitHubTopic;
  author: string | null;
  body: string;
  updatedAt: string;
  url: string;
  inReplyToId: number | null;
  threadId: number;
  replyTargetId: number;
}
export type PullRequestPage =
  | { operation: "pull_requests"; records: PullRequestRecord[] }
  | { operation: "review_comments"; records: ReviewCommentRecord[] };

function optionalText(value: unknown, field: string): string | null {
  return value == null ? null : text(value, field);
}

/** Read PR pages, then buffer review pages to resolve roots across page boundaries. */
export async function* readPullRequestPages(config: Pick<SuperAgentConfig, "repository">, run?: GhRunner, operations: readonly PullRequestPage["operation"][] = ["pull_requests", "review_comments"]): AsyncGenerator<PullRequestPage> {
  const repository = config.repository;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) throw new Error(`Invalid repository: ${repository}`);
  const [owner, name] = repository.split("/").map(encodeURIComponent);
  const base = `repos/${owner}/${name}/pulls`;
  const request = createGitHubRequest(repository, run);
  const fail = (operation: string, error: unknown): Error =>
    new Error(`GitHub ${operation} read for ${repository} failed: ${String(error)}`, { cause: error });
  async function* pages(operation: string, initial: string): AsyncGenerator<unknown[]> {
    let endpoint: string | null = initial;
    const seen = new Set<string>();
    while (endpoint) {
      if (seen.has(endpoint)) throw fail(operation, new Error(`repeated page ${endpoint}`));
      seen.add(endpoint);
      const page = await request(endpoint, operation);
      if (!Array.isArray(page.data)) throw fail(operation, new Error("expected an array"));
      yield page.data;
      endpoint = page.next;
    }
  }
  if (operations.includes("pull_requests")) for await (const page of pages("pull_requests", `${base}?state=all&per_page=100`)) {
    let records: PullRequestRecord[];
    try {
      records = page.map(value => {
        const raw = record(value);
        const state = text(raw.state, "state");
        if (state !== "open" && state !== "closed") throw new Error("invalid PR state");
        const mergedAt = optionalText(raw.merged_at, "merged_at");
        const head = raw.head == null ? null : record(raw.head);
        const headSha = head === null ? null : text(head.sha, "head.sha");
        if (headSha !== null && !/^[a-f0-9]{40}$/i.test(headSha)) throw new Error("invalid head.sha");
        return { type: "pull_request", platformId: text(raw.node_id, "node_id"),
          topic: { repository, type: "pull_request", number: number(raw.number) },
          status: mergedAt ? "merged" : state, updatedAt: text(raw.updated_at, "updated_at"),
          url: text(raw.html_url, "html_url"), closedAt: optionalText(raw.closed_at, "closed_at"), mergedAt, headSha };
      });
    } catch (error) { throw fail("pull_requests", error); }
    yield { operation: "pull_requests", records };
  }

  if (!operations.includes("review_comments")) return;
  type PartialReview = Omit<ReviewCommentRecord, "threadId" | "replyTargetId">;
  const reviewPages: PartialReview[][] = [];
  const reviews = new Map<number, PartialReview>();
  try {
    for await (const page of pages("review_comments", `${base}/comments?per_page=100`)) {
      const parsed = page.map(value => {
        const raw = record(value);
        const url = new URL(text(raw.pull_request_url, "pull_request_url"));
        const prefix = `/${base}/`;
        if (url.protocol !== "https:" || url.hostname !== "api.github.com" || !url.pathname.toLowerCase().startsWith(prefix.toLowerCase())) throw new Error("invalid review pull_request_url");
        const suffix = url.pathname.slice(prefix.length);
        if (!/^\d+$/.test(suffix)) throw new Error("invalid review PR number");
        const user = raw.user == null ? null : record(raw.user);
        const result: PartialReview = { type: "review_comment", platformId: text(raw.node_id, "node_id"),
          commentId: number(raw.id), topic: { repository, type: "pull_request", number: number(Number(suffix)) },
          author: user ? text(user.login, "author login") : null,
          body: typeof raw.body === "string" ? raw.body : (() => { throw new Error("invalid review body"); })(),
          updatedAt: text(raw.updated_at, "updated_at"), url: text(raw.html_url, "html_url"),
          inReplyToId: raw.in_reply_to_id == null ? null : number(raw.in_reply_to_id) };
        if (reviews.has(result.commentId)) throw new Error(`duplicate review comment ${result.commentId}`);
        reviews.set(result.commentId, result);
        return result;
      });
      reviewPages.push(parsed);
    }
    const resolved = reviewPages.map(page => page.map(item => {
      let current = item;
      const visited = new Set<number>();
      while (current.inReplyToId !== null) {
        if (visited.has(current.commentId)) throw new Error(`cyclic review parent chain at ${current.commentId}`);
        visited.add(current.commentId);
        const parent = reviews.get(current.inReplyToId);
        if (!parent || parent.topic.number !== item.topic.number) throw new Error(`invalid review parent ${current.inReplyToId} for comment ${item.commentId}`);
        current = parent;
      }
      return { ...item, threadId: current.commentId, replyTargetId: current.commentId };
    }));
    for (const records of resolved) yield { operation: "review_comments", records };
  } catch (error) { throw fail("review_comments", error); }
}
