import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SuperAgentConfig } from "./config.js";

export interface GitHubTopic { repository: string; type: "issue" | "pull_request"; number: number }
export interface GitHubRecord {
  platformId: string;
  type: "issue" | "comment";
  author: string | null;
  body: string | null;
  updatedAt: string;
  topic: GitHubTopic;
}
export type GitHubOperation = "issues" | "comments";
export interface GitHubPage { operation: GitHubOperation; records: GitHubRecord[] }
export type GhRunner = (args: string[]) => Promise<string>;
const execFileAsync = promisify(execFile);

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("expected an object");
  return value as Record<string, unknown>;
}
export function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("invalid number");
  return value;
}
export function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`invalid ${name}`);
  return value;
}
function normalize(raw: Record<string, unknown>, type: GitHubRecord["type"], topic: GitHubTopic): GitHubRecord {
  const user = raw.user == null ? null : record(raw.user);
  const author = user === null ? null : text(user.login, "author login");
  if (raw.body != null && typeof raw.body !== "string") throw new Error("invalid body");
  return { platformId: text(raw.node_id, "node_id"), type, author, body: raw.body == null ? null : raw.body as string,
    updatedAt: text(raw.updated_at, "updated_at"), topic };
}

export function createGitHubRequest(repository: string, run?: GhRunner) {
  const runner: GhRunner = run ?? (async args => (await execFileAsync("gh", args, { maxBuffer: 16 * 1024 * 1024 })).stdout);
  const request = async (endpoint: string, operation: string): Promise<{ data: unknown; next: string | null }> => {
    try {
      const output = await runner(["api", "--hostname", "github.com", "--include", "--method", "GET", "--header", "Accept: application/vnd.github.raw+json", endpoint]);
      const match = /^HTTP\/\S+\s+(\d{3})[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(output);
      if (!match || Number(match[1]) !== 200) throw new Error("invalid HTTP response");
      const data: unknown = JSON.parse(match[3]);
      const link = match[2].split(/\r?\n/).find(line => /^link:/i.test(line));
      let next: string | null = null;
      if (link) {
        for (const part of link.slice(link.indexOf(":") + 1).split(/,\s*(?=<)/)) {
          const parsed = /^\s*<([^>]+)>\s*;\s*rel="([^"]+)"\s*$/.exec(part);
          if (!parsed) throw new Error("invalid Link header");
          if (parsed[2].split(/\s+/).includes("next")) {
            const url = new URL(parsed[1]);
            if (url.protocol !== "https:" || url.hostname !== "api.github.com" || url.username || url.password || url.port || url.hash) throw new Error("invalid next page URL");
            next = url.pathname.slice(1) + url.search;
          }
        }
      }
      return { data, next };
    } catch (error) {
      throw new Error(`GitHub ${operation} read for ${repository} failed (${endpoint}): ${String(error)}`, { cause: error });
    }
  };
  return request;
}

/** Read GitHub API pages in order. Errors after a yielded page reject the next iteration. */
export async function* readGitHubPages(config: Pick<SuperAgentConfig, "repository">, run?: GhRunner, operations: readonly GitHubOperation[] = ["issues", "comments"]): AsyncGenerator<GitHubPage> {
  const repository = config.repository;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) throw new Error(`Invalid repository: ${repository}`);
  const [owner, name] = repository.split("/").map(encodeURIComponent);
  const base = `repos/${owner}/${name}/issues`;
  const request = createGitHubRequest(repository, run);
  for (const operation of operations) {
    let endpoint: string | null = operation === "issues" ? `${base}?state=all&per_page=100` : `${base}/comments?per_page=100`;
    const seen = new Set<string>();
    const parents = new Map<number, GitHubTopic["type"]>();
    while (endpoint) {
      if (seen.has(endpoint)) throw new Error(`GitHub ${operation} read for ${repository} failed: repeated page ${endpoint}`);
      seen.add(endpoint);
      const page = await request(endpoint, operation);
      try {
        if (!Array.isArray(page.data)) throw new Error("expected an array");
        const records: GitHubRecord[] = [];
        for (const value of page.data) {
          const raw = record(value);
          if (operation === "issues") {
            if ("pull_request" in raw) continue;
            records.push(normalize(raw, "issue", { repository, type: "issue", number: number(raw.number) }));
          } else {
            const issueUrl = new URL(text(raw.issue_url, "issue_url"));
            const expectedPath = `/${base}/`;
            if (issueUrl.protocol !== "https:" || issueUrl.hostname !== "api.github.com" || !issueUrl.pathname.toLowerCase().startsWith(expectedPath.toLowerCase())) throw new Error("invalid comment issue_url");
            const suffix = issueUrl.pathname.slice(expectedPath.length);
            if (!/^\d+$/.test(suffix)) throw new Error("invalid comment issue number");
            const issueNumber = number(Number(suffix));
            let type = parents.get(issueNumber);
            if (!type) {
              const parent = record((await request(`${base}/${issueNumber}`, operation)).data);
              if (number(parent.number) !== issueNumber) throw new Error("parent issue number mismatch");
              type = "pull_request" in parent ? "pull_request" : "issue";
              parents.set(issueNumber, type);
            }
            records.push(normalize(raw, "comment", { repository, type, number: issueNumber }));
          }
        }
        yield { operation, records };
      } catch (error) {
        throw new Error(`GitHub ${operation} read for ${repository} failed (${endpoint}): ${String(error)}`, { cause: error });
      }
      endpoint = page.next;
    }
  }
}
