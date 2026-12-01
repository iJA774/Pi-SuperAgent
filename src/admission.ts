import { HtmlRenderer, Parser } from "commonmark";
import { Parser as HtmlParser } from "htmlparser2";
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
  // Reserve sentinels absent from both source and decoded HTML text/attributes.
  const originalHtml = new HtmlRenderer().render(new Parser().parse(markdown));
  let decoded = "";
  const probe = new HtmlParser({
    ontext(value) { decoded += value; },
    onopentag(_name, attributes) { decoded += Object.values(attributes).join(""); },
  }, { decodeEntities: true });
  probe.end(originalHtml);
  let marker = "\uE000";
  while (markdown.includes(marker) || decoded.includes(marker)) marker += "\uE001";
  let originOpen = "\uE002", originClose = "\uE003";
  while (markdown.includes(originOpen) || markdown.includes(originClose) || decoded.includes(originOpen) || decoded.includes(originClose)) { originOpen += "\uE002"; originClose += "\uE003"; }
  // Mark literal @, and track decoded/escaped characters through rendering.
  const marked = markdown.replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/gi, value => originOpen + value + originClose)
    .replace(/\\+([^\w\s@])/g, (value, char: string) => {
      const count = value.length - char.length;
      return count % 2 ? "\\".repeat(count - 1) + originOpen + "\\" + char + originClose : value;
    });
  const literal = marked.replace(/\\*@/g, match => {
    const slashes = match.length - 1;
    return "\\".repeat(slashes) + (slashes % 2 ? "@" : marker);
  });
  const rendered = new HtmlRenderer().render(new Parser().parse(literal));
  const asciiLogin = [...asciiFold(login)].map(char => /[a-z]/.test(char) ? `[${char}${char.toUpperCase()}]` : char).join("");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_@/${marker}])${marker}${asciiLogin}(?![\\p{L}\\p{N}_@/${marker}-]|\\.[\\p{L}\\p{N}])`, "gu");
  const hidden = new Set(["code", "pre", "blockquote", "script", "style"]);
  const blocks = new Set(["p", "div", "br", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "tr", "td"]);
  let depth = 0;
  let visible = "";
  const parser = new HtmlParser({
    onopentag(name) { if (hidden.has(name)) { depth++; visible += " "; } else if (!depth && blocks.has(name)) visible += " "; },
    onclosetag(name) { if (hidden.has(name)) { depth--; visible += " "; } else if (!depth && blocks.has(name)) visible += " "; },
    ontext(value) { if (!depth) visible += value; },
  }, { decodeEntities: true });
  parser.end(rendered);
  let plain = "", markedOrigin = false;
  const origins: boolean[] = [];
  for (let i = 0; i < visible.length;) {
    if (visible.startsWith(originOpen, i)) { markedOrigin = true; i += originOpen.length; continue; }
    if (visible.startsWith(originClose, i)) { markedOrigin = false; i += originClose.length; continue; }
    plain += visible[i]; origins.push(markedOrigin); i++;
  }
  for (const match of plain.matchAll(pattern)) {
    if (!origins.slice(match.index, match.index + marker.length + login.length).some(Boolean)) return true;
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
