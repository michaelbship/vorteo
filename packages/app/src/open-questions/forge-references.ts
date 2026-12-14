import { questionOptions, type AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { parseGitRemoteLocation } from "@getpaseo/protocol/git-remote";
import { forgeFromRemoteUrl, getForgePresentation } from "@/git/forge";
import { createForgeShorthand, type ForgeShorthand } from "@/git/forge-shorthand";
import { buildForgeReferenceUrl } from "@/git/forge-url";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { isHttpUrl } from "@/utils/http-url";

export interface QuestionPullRequestSummary {
  number?: number;
  url: string;
  title: string;
  state?: string;
  isMerged?: boolean;
  isDraft?: boolean;
}

export interface QuestionForgeContext {
  forge: string | null;
  remoteUrl: string | null;
  pullRequest?: QuestionPullRequestSummary | null;
}

export interface QuestionForgeLink {
  key: string;
  kind: "pr" | "issue";
  forge: string;
  number: number;
  repo: string | null;
  label: string;
  title?: string;
  stateLabel?: string;
  href: string;
  isPrimaryPullRequest?: boolean;
}

export type QuestionDescriptionBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "bullet"; marker: string; text: string };

type WorkspaceForgeFields = Pick<
  WorkspaceDescriptor,
  "projectId" | "forge" | "gitRuntime" | "githubRuntime" | "project"
>;

const REPO_PATTERN = String.raw`[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+`;
const NUMBER_PATTERN = String.raw`[1-9][0-9]{0,8}`;
const BEFORE_REF = String.raw`(?<![A-Za-z0-9_./@#!&-])`;
const AFTER_REF = String.raw`(?![A-Za-z0-9_])`;

const GITHUB_INLINE_SHORTHAND_PATTERN = `${BEFORE_REF}(?:(?:PR|pull\\s+request)\\s+)?(?:${REPO_PATTERN})?#${NUMBER_PATTERN}${AFTER_REF}`;
const GITHUB_INLINE_PARSE = new RegExp(
  String.raw`^(?:(PR|pull\s+request)\s+)?(?:(${REPO_PATTERN}))?#(${NUMBER_PATTERN})$`,
  "i",
);

const EXPLICIT_FORGE_URL =
  /https?:\/\/([A-Za-z0-9.-]+(?::\d+)?)\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)\/(?:(pull|issues)|-\/(merge_requests|issues))\/([1-9][0-9]{0,8})(?=[/?#\s.,;:!)"'\]>]|$)/gi;

const SHORTHAND_EXTRACT = new RegExp(
  `${BEFORE_REF}(?:(PRs?|pull\\s+requests?|MRs?|merge\\s+requests?)\\s+)?(?:(${REPO_PATTERN}))?([#!])(${NUMBER_PATTERN})${AFTER_REF}`,
  "gi",
);

const PR_CONTINUATION_BEFORE =
  /(?:PRs?|pull\s+requests?)\s+#\d+(?:\s*,\s*#\d+)*\s*(?:,|and|&|\/)\s*$/i;
const MR_CONTINUATION_BEFORE =
  /(?:MRs?|merge\s+requests?)\s+!\d+(?:\s*,\s*!\d+)*\s*(?:,|and|&|\/)\s*$/i;

const BULLET_LINE = /^\s*([-*•]|\d+\.)\s+(.+)$/;
const DENSE_PARAGRAPH_MIN_LENGTH = 180;
const SENTENCE_BREAK_BEFORE =
  /(?<=[.!?]["')\]]?)\s+(?=(?:(?:PRs?|pull\s+requests?|issues?|MRs?|merge\s+requests?)\s+)?(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?[#][1-9]\d*\b|(?:Still\s+excluded|Also\s+excluded|Excluded\b|Deferred\b|Note:|Recommendation:|Summary:|Context:|Risk:|Next\s+steps?:))/i;

function readWorkspaceRemoteUrl(workspace: WorkspaceForgeFields | undefined): string | null {
  return workspace?.gitRuntime?.remoteUrl ?? workspace?.project?.checkout?.remoteUrl ?? null;
}

/**
 * Resolves the repository remote, forge id, and optional workspace pull request for a thread.
 * Falls back to sibling workspaces in the same project when a system/triage workspace has no
 * direct checkout remote attached.
 */
export function resolveQuestionForgeContext(
  agent: Pick<Agent, "workspaceId"> | undefined,
  workspaces: ReadonlyMap<string, WorkspaceForgeFields> | undefined,
): QuestionForgeContext | null {
  if (!agent?.workspaceId || !workspaces) return null;
  const workspace = workspaces.get(agent.workspaceId);
  if (!workspace) return null;

  let remoteUrl = readWorkspaceRemoteUrl(workspace);
  let forge = workspace.forge ?? forgeFromRemoteUrl(remoteUrl);

  if (!remoteUrl && workspace.projectId) {
    for (const candidate of workspaces.values()) {
      if (candidate.projectId !== workspace.projectId) continue;
      const candidateRemote = readWorkspaceRemoteUrl(candidate);
      if (candidateRemote) {
        remoteUrl = candidateRemote;
        forge = forge ?? candidate.forge ?? forgeFromRemoteUrl(candidateRemote);
        break;
      }
    }
  }

  const rawPr = workspace.githubRuntime?.pullRequest;
  const pullRequest =
    rawPr && isHttpUrl(rawPr.url)
      ? {
          number: rawPr.number,
          url: rawPr.url,
          title: rawPr.title,
          state: rawPr.state,
          isMerged: rawPr.isMerged,
          isDraft: rawPr.isDraft,
        }
      : null;

  if (!remoteUrl && !pullRequest) return null;
  return {
    forge: forge ?? (pullRequest ? "github" : null),
    remoteUrl,
    pullRequest,
  };
}

function buildGithubPullUrl(remoteUrl: string, repo: string | null, number: number): string | null {
  const issueUrl = buildForgeReferenceUrl("github", {
    remoteUrl,
    repo,
    sigil: "#",
    number,
  });
  return issueUrl ? issueUrl.replace(/\/issues\/(\d+)$/, "/pull/$1") : null;
}

/**
 * Builds an inline `ForgeShorthand` for `LinkedText` so `#840`, `PR #815`, and `owner/repo#42`
 * inside question titles, descriptions, and option copy become directly clickable.
 */
export function createQuestionForgeShorthand(
  context: QuestionForgeContext | null | undefined,
): ForgeShorthand | null {
  if (!context?.remoteUrl) return null;
  const forge = context.forge ?? forgeFromRemoteUrl(context.remoteUrl);
  if (!forge) return null;

  if (forge === "github") {
    const remoteUrl = context.remoteUrl;
    if (!buildForgeReferenceUrl("github", { remoteUrl, sigil: "#", number: 1 })) return null;
    return {
      pattern: GITHUB_INLINE_SHORTHAND_PATTERN,
      resolve(text) {
        const match = GITHUB_INLINE_PARSE.exec(text);
        if (!match) return null;
        const isPr = Boolean(match[1]);
        const repo = match[2] ?? null;
        const number = Number(match[3]);
        return isPr
          ? buildGithubPullUrl(remoteUrl, repo, number)
          : buildForgeReferenceUrl("github", { remoteUrl, repo, sigil: "#", number });
      },
    };
  }

  return createForgeShorthand({ forge, remoteUrl: context.remoteUrl });
}

function formatPullRequestState(pr: QuestionPullRequestSummary): string | undefined {
  if (pr.isMerged || pr.state?.toUpperCase() === "MERGED") return "Merged";
  if (pr.isDraft) return "Draft";
  if (pr.state?.toUpperCase() === "CLOSED") return "Closed";
  if (pr.state?.toUpperCase() === "OPEN") return "Open";
  return undefined;
}

function defaultRepoPath(remoteUrl: string | null | undefined): string | null {
  return remoteUrl ? (parseGitRemoteLocation(remoteUrl)?.path ?? null) : null;
}

function normalizeRepo(repo: string | null | undefined): string | null {
  return repo ? repo.toLowerCase() : null;
}

function formatLinkLabel(input: {
  kind: "pr" | "issue";
  forge: string;
  number: number;
  repo: string | null;
  defaultRepo: string | null;
}): string {
  const presentation = getForgePresentation(input.forge);
  const sigil = input.kind === "pr" ? presentation.numberPrefix : presentation.issueNumberPrefix;
  const sameRepo =
    !input.repo ||
    (input.defaultRepo !== null && normalizeRepo(input.repo) === normalizeRepo(input.defaultRepo));
  if (!sameRepo && input.repo) {
    return `${input.repo}${sigil}${input.number}`;
  }
  if (input.kind === "pr") {
    return `${presentation.changeRequestAbbrev} ${sigil}${input.number}`;
  }
  return `${sigil}${input.number}`;
}

function upsertLink(
  links: QuestionForgeLink[],
  byKey: Map<string, QuestionForgeLink>,
  candidate: QuestionForgeLink,
): void {
  const existing = byKey.get(candidate.key);
  if (!existing) {
    byKey.set(candidate.key, candidate);
    links.push(candidate);
    return;
  }
  // Upgrade an issue reference to a PR reference if any mention or URL identifies it as a PR.
  if (existing.kind === "issue" && candidate.kind === "pr") {
    existing.kind = "pr";
    existing.label = candidate.label;
    existing.href = candidate.href;
  }
  if (!existing.title && candidate.title) existing.title = candidate.title;
  if (!existing.stateLabel && candidate.stateLabel) existing.stateLabel = candidate.stateLabel;
  if (candidate.isPrimaryPullRequest) existing.isPrimaryPullRequest = true;
}

function collectQuestionTextSpans(question: AgentQuestion): string[] {
  const spans = [question.question, question.why];
  for (const option of questionOptions(question.input)) {
    spans.push(option.label);
    if (option.description) spans.push(option.description);
  }
  return spans;
}

function extractExplicitUrlLinks(
  spans: readonly string[],
  defaultRepo: string | null,
  links: QuestionForgeLink[],
  byKey: Map<string, QuestionForgeLink>,
): void {
  for (const span of spans) {
    if (!span.includes("http://") && !span.includes("https://")) continue;
    for (const match of span.matchAll(EXPLICIT_FORGE_URL)) {
      const href = match[0];
      const host = match[1]!;
      const repo = match[2]!;
      const ghSegment = match[3]?.toLowerCase();
      const glSegment = match[4]?.toLowerCase();
      const number = Number(match[5]);
      if (!isHttpUrl(href) || !Number.isSafeInteger(number) || number <= 0) continue;

      const isGitLab = Boolean(glSegment);
      const kind: "pr" | "issue" =
        ghSegment === "pull" || glSegment === "merge_requests" ? "pr" : "issue";
      const forge = isGitLab
        ? "gitlab"
        : (forgeFromRemoteUrl(`https://${host}/${repo}`) ?? "github");
      const key = `${normalizeRepo(repo) ?? repo}:${number}`;
      upsertLink(links, byKey, {
        key,
        kind,
        forge,
        number,
        repo,
        label: formatLinkLabel({ kind, forge, number, repo, defaultRepo }),
        href,
      });
    }
  }
}

function isPrContinuationMatch(sigil: "#" | "!", before: string): boolean {
  return (
    (sigil === "#" && PR_CONTINUATION_BEFORE.test(before)) ||
    (sigil === "!" && MR_CONTINUATION_BEFORE.test(before))
  );
}

function buildShorthandLink(input: {
  match: RegExpExecArray;
  span: string;
  forge: string;
  remoteUrl: string;
  defaultRepo: string | null;
}): QuestionForgeLink | null {
  const { match, span, forge, remoteUrl, defaultRepo } = input;
  const index = match.index ?? 0;
  const prefix = match[1];
  const explicitRepo = match[2] ?? null;
  const sigil = match[3] as "#" | "!";
  const number = Number(match[4]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;

  // Skip matches inside an http(s) URL fragment.
  const before = span.slice(Math.max(0, index - 80), index);
  if (/https?:\/\/\S*$/i.test(before)) return null;

  const isPr = sigil === "!" || Boolean(prefix) || isPrContinuationMatch(sigil, before);
  const kind: "pr" | "issue" = isPr ? "pr" : "issue";
  const href =
    forge === "github" && isPr
      ? buildGithubPullUrl(remoteUrl, explicitRepo, number)
      : buildForgeReferenceUrl(forge, { remoteUrl, repo: explicitRepo, sigil, number });
  if (!href || !isHttpUrl(href)) return null;

  const repo = explicitRepo ?? defaultRepo;
  return {
    key: `${normalizeRepo(repo) ?? "repo"}:${number}`,
    kind,
    forge,
    number,
    repo,
    label: formatLinkLabel({ kind, forge, number, repo, defaultRepo }),
    href,
  };
}

function extractShorthandLinks(
  spans: readonly string[],
  context: QuestionForgeContext,
  defaultRepo: string | null,
  links: QuestionForgeLink[],
  byKey: Map<string, QuestionForgeLink>,
): void {
  if (!context.remoteUrl) return;
  const forge = context.forge ?? forgeFromRemoteUrl(context.remoteUrl);
  if (!forge) return;

  for (const span of spans) {
    for (const match of span.matchAll(SHORTHAND_EXTRACT)) {
      const candidate = buildShorthandLink({
        match,
        span,
        forge,
        remoteUrl: context.remoteUrl,
        defaultRepo,
      });
      if (candidate) upsertLink(links, byKey, candidate);
    }
  }
}

/**
 * Extracts deduplicated, ordered GitHub/forge PR and issue links associated with an Open Question.
 * Combines the thread's active workspace pull request (when present), explicit forge URLs, and
 * shorthand references (`PR #815`, `#840`, `owner/repo#42`) in the question copy.
 */
export function extractQuestionForgeLinks(
  question: AgentQuestion,
  context: QuestionForgeContext | null | undefined,
): QuestionForgeLink[] {
  const links: QuestionForgeLink[] = [];
  const byKey = new Map<string, QuestionForgeLink>();
  const defaultRepo = defaultRepoPath(context?.remoteUrl);

  if (context?.pullRequest && isHttpUrl(context.pullRequest.url)) {
    const pr = context.pullRequest;
    const forge = context.forge ?? forgeFromRemoteUrl(pr.url) ?? "github";
    const number = pr.number ?? 0;
    const parsedFromUrl = EXPLICIT_FORGE_URL.exec(pr.url);
    EXPLICIT_FORGE_URL.lastIndex = 0;
    const repo = parsedFromUrl?.[2] ?? defaultRepo;
    const resolvedNumber = number > 0 ? number : Number(parsedFromUrl?.[5] ?? 0);
    const key =
      resolvedNumber > 0 ? `${normalizeRepo(repo) ?? "repo"}:${resolvedNumber}` : `pr:${pr.url}`;
    const label =
      resolvedNumber > 0
        ? formatLinkLabel({ kind: "pr", forge, number: resolvedNumber, repo, defaultRepo })
        : getForgePresentation(forge).changeRequestNoun;
    upsertLink(links, byKey, {
      key,
      kind: "pr",
      forge,
      number: resolvedNumber,
      repo,
      label,
      title: pr.title.trim() || undefined,
      stateLabel: formatPullRequestState(pr),
      href: pr.url,
      isPrimaryPullRequest: true,
    });
  }

  const spans = collectQuestionTextSpans(question);
  extractExplicitUrlLinks(spans, defaultRepo, links, byKey);
  if (context) {
    extractShorthandLinks(spans, context, defaultRepo, links, byKey);
  }

  return links;
}

/**
 * Formats a question's `why` description into clean, scannable paragraph and bullet blocks.
 * Preserves explicit newlines and lists; splits dense monolithic PR/issue paragraphs at clear
 * sentence boundaries so each referenced item reads cleanly without losing any words.
 */
export function formatQuestionDescriptionBlocks(why: string): QuestionDescriptionBlock[] {
  const trimmed = why.trim();
  if (!trimmed) return [];

  const blocks: QuestionDescriptionBlock[] = [];
  const rawParagraphs = trimmed.split(/\r?\n\s*\r?\n+/);

  for (const rawParagraph of rawParagraphs) {
    const lines = rawParagraph
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;

    if (lines.length > 1 && lines.some((line) => BULLET_LINE.test(line))) {
      for (const line of lines) {
        const bullet = BULLET_LINE.exec(line);
        if (bullet) {
          blocks.push({ kind: "bullet", marker: bullet[1]!, text: bullet[2]!.trim() });
        } else {
          blocks.push({ kind: "paragraph", text: line });
        }
      }
      continue;
    }

    const joined = lines.join(" ");
    if (lines.length === 1 && joined.length >= DENSE_PARAGRAPH_MIN_LENGTH) {
      const parts = joined
        .split(SENTENCE_BREAK_BEFORE)
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (parts.length > 1) {
        for (const part of parts) {
          blocks.push({ kind: "paragraph", text: part });
        }
        continue;
      }
    }

    blocks.push({ kind: "paragraph", text: joined });
  }

  return blocks;
}
