import { Parser } from "commonmark";
import type { IntakeEvent, IntakeSource } from "./intake.js";

export type AdmissionAction = "start" | "expand" | "stop";
export type AdmissionRule =
  | { id: string; enabled: boolean; source: "pull_requests"; status: "open" | "closed" | "merged" }
  | { id: string; enabled: boolean; source: "check_runs"; conclusion: string }
  | { id: string; enabled: boolean; source: "issues" | "comments" | "review_comments" };
export interface ActionGrant { actor: string; action: AdmissionAction; repository: string; scope: string }
export interface AdmissionPolicy { version: string; explicitRequesters: readonly string[]; rules: readonly AdmissionRule[]; grants: readonly ActionGrant[] }
export interface AdmissionDecision { eventId: string; policyVersion: string; decision: "explicit_request" | "candidate" | "ignore"; reason: string; ruleId: string | null }
export interface AuthorizationDecision { eventId: string; policyVersion: string; action: AdmissionAction; scope: string; allowed: boolean; reason: string }

const asciiFold = (value: string) => value.replace(/[A-Z]/g, char => char.toLowerCase());
const same = (a: string, b: string) => asciiFold(a) === asciiFold(b);
const sources: Record<IntakeSource, string> = { issues: "issue", comments: "comment", pull_requests: "pull_request", review_comments: "review_comment", check_runs: "check_run" };
function validEvent(event: IntakeEvent, repository: string): boolean {
  return sources[event.source] === event.record.type && same(event.record.topic.repository, repository) &&
    (event.source !== "issues" || event.record.topic.type === "issue") &&
    (event.source !== "pull_requests" && event.source !== "review_comments" && event.source !== "check_runs" || event.record.topic.type === "pull_request");
}
function author(event: IntakeEvent): string | null {
  const item = event.record;
  return item.type === "issue" || item.type === "comment" || item.type === "review_comment" ? item.author : null;
}
function body(event: IntakeEvent): string | null {
  const item = event.record;
  return item.type === "issue" || item.type === "comment" || item.type === "review_comment" ? item.body : null;
}

/** Recognize literal account mentions only in unquoted, non-code Markdown text. */
export function hasDirectMention(markdown: string, login: string): boolean {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(login)) return false;
  // Keep escaped @ and encoded username characters non-mentionable, but preserve
  // encoded or escaped slashes so rendered team mentions remain disqualified.
  const literal = markdown.replace(/\\+@/g, match => "\\".repeat(Math.floor((match.length - 1) / 2) * 2) + ((match.length - 1) % 2 ? "\uE000" : "@"))
    .replace(/&#(?:0*47|x0*2f);|&sol;|\\\//gi, "/")
    .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/gi, "\uE001");
  const root = new Parser().parse(literal);
  const asciiLogin = [...asciiFold(login)].map(char => /[a-z]/.test(char) ? `[${char}${char.toUpperCase()}]` : char).join("");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_@/])@${asciiLogin}(?![\\p{L}\\p{N}_@/-]|\\.[\\p{L}\\p{N}])`, "u");
  const walker = root.walker();
  const htmlStack: string[] = [];
  let entry;
  while ((entry = walker.next())) {
    if (!entry.entering) continue;
    let parent = entry.node.parent;
    let hidden = false;
    while (parent) {
      if (parent.type === "block_quote" || parent.type === "image") { hidden = true; break; }
      parent = parent.parent;
    }
    if (hidden) continue;
    if (entry.node.type === "html_inline" || entry.node.type === "html_block") {
      const html = (entry.node.literal ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
      const tags = /<\s*(\/?)\s*(code|pre|blockquote)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
      let tag;
      while ((tag = tags.exec(html))) {
        const name = asciiFold(tag[2]);
        if (!tag[1]) htmlStack.push(name);
        else {
          const index = htmlStack.lastIndexOf(name);
          if (index >= 0) htmlStack.splice(index);
        }
      }
    } else if (entry.node.type === "text" && htmlStack.length === 0 && pattern.test(entry.node.literal ?? "")) return true;
  }
  return false;
}

/** Deterministic qualification; it does not grant any action permission. */
export function decideAdmission(event: IntakeEvent, repository: string, agent: string, policy: AdmissionPolicy): AdmissionDecision {
  const result = (decision: AdmissionDecision["decision"], reason: string, ruleId: string | null = null): AdmissionDecision =>
    ({ eventId: event.id, policyVersion: policy.version, decision, reason, ruleId });
  if (!validEvent(event, repository)) return result("ignore", "repository_or_type_mismatch");
  const sender = author(event);
  if (sender && same(sender, agent)) return result("ignore", "agent_authored");
  const message = body(event);
  if (message !== null && hasDirectMention(message, agent)) {
    if (sender && policy.explicitRequesters.some(login => same(login, sender))) return result("explicit_request", "authorized_direct_mention");
    return result("ignore", "unauthorized_direct_mention");
  }
  for (const rule of policy.rules) {
    if (!rule.enabled || rule.source !== event.source) continue;
    const item = event.record;
    if (rule.source === "pull_requests" && (item.type !== "pull_request" || item.status !== rule.status)) continue;
    if (rule.source === "check_runs" && (item.type !== "check_run" || item.conclusion !== rule.conclusion)) continue;
    return result("candidate", "matched_rule", rule.id);
  }
  return result("ignore", "no_matching_request_or_rule");
}

/** Verify the platform sender's exact action and scope; context never grants permissions. */
export function authorizeAction(event: IntakeEvent, repository: string, agent: string, policy: AdmissionPolicy,
  action: AdmissionAction, scope: string): AuthorizationDecision {
  const sender = author(event);
  const allowed = Boolean(validEvent(event, repository) && sender && !same(sender, agent) && scope &&
    policy.grants.some(grant => same(grant.actor, sender) && same(grant.repository, repository) && grant.action === action && grant.scope === scope));
  return { eventId: event.id, policyVersion: policy.version, action, scope, allowed, reason: allowed ? "matching_grant" : "no_matching_grant" };
}
