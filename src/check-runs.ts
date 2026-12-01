import type { SuperAgentConfig } from "./config.js";
import { createGitHubRequest, number, record, text } from "./github.js";
import type { GhRunner, GitHubTopic } from "./github.js";

/** A trusted observation that a PR was associated with a commit in this repository. */
export interface PullRequestCommitAssociation { repository: string; pullRequestNumber: number; sha: string }
export interface CheckRunRecord {
  type: "check_run";
  runId: number;
  headSha: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  url: string | null;
  version: string;
  topic: GitHubTopic;
}
export interface CheckRunPage { operation: "check_runs"; records: CheckRunRecord[] }
const fullSha = (sha: string) => /^[a-f0-9]{40}$/i.test(sha);
function optional(value: unknown, name: string): string | null { return value == null ? null : text(value, name); }

/** Read one SHA with caller-supplied current or historical PR associations. */
export async function* readCheckRunPages(config: Pick<SuperAgentConfig, "repository">, sha: string,
  associations: readonly PullRequestCommitAssociation[], run?: GhRunner): AsyncGenerator<CheckRunPage> {
  const repository = config.repository;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository) || !fullSha(sha)) throw new Error(`GitHub check_runs read for ${repository} SHA ${sha} failed: invalid repository or full SHA`);
  const operation = "check_runs";
  const fail = (error: unknown) => new Error(`GitHub ${operation} read for ${repository} SHA ${sha} failed: ${String(error)}`, { cause: error });
  const prNumbers = new Set<number>();
  try {
    for (const association of associations) {
      if (typeof association.repository !== "string" || typeof association.sha !== "string" || !fullSha(association.sha)) throw new Error("invalid PR association");
      const pr = number(association.pullRequestNumber);
      if (association.repository.toLowerCase() === repository.toLowerCase() && association.sha.toLowerCase() === sha.toLowerCase()) prNumbers.add(pr);
    }
  } catch (error) { throw fail(error); }
  const [owner, name] = repository.split("/").map(encodeURIComponent);
  let endpoint: string | null = `repos/${owner}/${name}/commits/${sha}/check-runs?filter=all&per_page=100`;
  const request = createGitHubRequest(repository, run);
  const seen = new Set<string>();
  while (endpoint) {
    try {
      if (seen.has(endpoint)) throw new Error(`repeated page ${endpoint}`);
      seen.add(endpoint);
      const page = await request(endpoint, operation);
      const data = record(page.data);
      if (!Array.isArray(data.check_runs)) throw new Error("invalid check_runs array");
      const records: CheckRunRecord[] = [];
      for (const entry of data.check_runs) {
        const raw = record(entry);
        const headSha = text(raw.head_sha, "head_sha");
        if (!fullSha(headSha)) throw new Error("invalid head_sha");
        if (headSha.toLowerCase() !== sha.toLowerCase()) continue;
        const runId = number(raw.id);
        const status = text(raw.status, "status");
        const conclusion = optional(raw.conclusion, "conclusion");
        const startedAt = optional(raw.started_at, "started_at");
        const completedAt = optional(raw.completed_at, "completed_at");
        const url = optional(raw.details_url, "details_url") ?? optional(raw.html_url, "html_url");
        const version = JSON.stringify([status, conclusion, startedAt, completedAt]);
        for (const pullRequestNumber of prNumbers) records.push({ type: "check_run", runId, headSha, status, conclusion, startedAt, completedAt, url, version,
          topic: { repository, type: "pull_request", number: pullRequestNumber } });
      }
      yield { operation, records };
      endpoint = page.next;
    } catch (error) { throw fail(error); }
  }
}
