import { ARTIFACT_LINK_PREFIX, parseArtifactLink } from "@getpaseo/protocol/artifact-link";
import type { ForgeShorthand } from "@/git/forge-shorthand";
import { isHttpUrl } from "@/utils/http-url";

export type LinkedTextSegment =
  | { kind: "text"; start: number; text: string }
  | { kind: "link"; start: number; label: string; href: string };

export interface SplitLinkedTextOptions {
  shorthand?: ForgeShorthand | null;
}

// Matches either an explicit Markdown link `[label](href)` or a bare `http(s)://...` /
// `vorteo-artifact:...` link. Balanced parenthesized segments inside URLs stay included; trailing
// sentence punctuation is trimmed below so links at the end of clauses keep punctuation outside
// the clickable span.
const URL_CHAR = String.raw`[^\s<>()"'\x60]`;
const URL_PAREN_GROUP = String.raw`\(${URL_CHAR}*\)`;
const URL_BODY = String.raw`https?://(?:${URL_CHAR}|${URL_PAREN_GROUP})+`;
// The version id alphabet only, so punctuation of any script after a bare link stays text.
const ARTIFACT_BODY = String.raw`[Vv][Oo][Rr][Tt][Ee][Oo]-[Aa][Rr][Tt][Ii][Ff][Aa][Cc][Tt]:[A-Za-z0-9_-]+`;
const LINK_TARGET = String.raw`(?:${URL_BODY}|${ARTIFACT_BODY})`;
const LINK_TOKEN = new RegExp(
  String.raw`\[((?:\\.|[^\]\\\r\n])+)\]\((${LINK_TARGET})\)|(${LINK_TARGET})`,
  "g",
);

function isAllowedLinkHref(href: string): boolean {
  return isHttpUrl(href) || parseArtifactLink(href) !== null;
}

function unescapeMarkdownLinkLabel(label: string): string {
  return label.replace(/\\([\\[\]`<>&*_])/g, "$1");
}

const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", '"', "'", "`", ">"]);

function countChar(value: string, target: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === target) count += 1;
  }
  return count;
}

/** Strips trailing clause punctuation and unmatched closing brackets from a bare URL candidate. */
function trimTrailingUrlPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ")" && countChar(raw.slice(0, end), ")") > countChar(raw.slice(0, end), "(")) {
      end -= 1;
      continue;
    }
    if (ch === "]" && countChar(raw.slice(0, end), "]") > countChar(raw.slice(0, end), "[")) {
      end -= 1;
      continue;
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function pushText(segments: LinkedTextSegment[], start: number, text: string): void {
  if (!text) return;
  const previous = segments[segments.length - 1];
  if (previous && previous.kind === "text") {
    previous.text += text;
    return;
  }
  segments.push({ kind: "text", start, text });
}

function pushPlainOrShorthand(
  segments: LinkedTextSegment[],
  baseStart: number,
  text: string,
  shorthand: ForgeShorthand | null | undefined,
): void {
  if (!text) return;
  if (!shorthand) {
    pushText(segments, baseStart, text);
    return;
  }
  const pattern = new RegExp(shorthand.pattern, "gi");
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const raw = match[0];
    if (!raw) continue;
    const href = shorthand.resolve(raw);
    if (!href || !isHttpUrl(href)) continue;
    if (start > cursor) {
      pushText(segments, baseStart + cursor, text.slice(cursor, start));
    }
    segments.push({ kind: "link", start: baseStart + start, label: raw, href });
    cursor = start + raw.length;
  }
  if (cursor < text.length) {
    pushText(segments, baseStart + cursor, text.slice(cursor));
  }
}

/**
 * Splits user-facing prose into plain text and safe `http:`/`https:` or `vorteo-artifact:` link
 * segments. When `shorthand` is provided, also links recognized forge references (such as `#42` or
 * `PR #42`) in non-URL spans. Preserves exact text when no links are present.
 */
export function splitLinkedText(
  text: string,
  options?: SplitLinkedTextOptions,
): LinkedTextSegment[] {
  if (!text) return [];
  const shorthand = options?.shorthand ?? null;
  const hasHttp = text.includes("http://") || text.includes("https://");
  const hasArtifact = text.toLowerCase().includes(ARTIFACT_LINK_PREFIX);
  if (!hasHttp && !hasArtifact && !shorthand) {
    return [{ kind: "text", start: 0, text }];
  }

  if (!hasHttp && !hasArtifact) {
    const segments: LinkedTextSegment[] = [];
    pushPlainOrShorthand(segments, 0, text, shorthand);
    return segments;
  }

  const segments: LinkedTextSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(LINK_TOKEN)) {
    const start = match.index ?? 0;
    const raw = match[0];
    if (start > cursor) {
      pushPlainOrShorthand(segments, cursor, text.slice(cursor, start), shorthand);
    }

    const mdLabel = match[1];
    const mdHref = match[2];
    const bareCandidate = match[3];

    if (mdLabel !== undefined && mdHref !== undefined) {
      if (isAllowedLinkHref(mdHref)) {
        segments.push({
          kind: "link",
          start,
          label: unescapeMarkdownLinkLabel(mdLabel),
          href: mdHref,
        });
      } else {
        pushPlainOrShorthand(segments, start, raw, shorthand);
      }
    } else if (bareCandidate !== undefined) {
      const { url, trailing } = trimTrailingUrlPunctuation(bareCandidate);
      if (isAllowedLinkHref(url)) {
        segments.push({ kind: "link", start, label: url, href: url });
        pushPlainOrShorthand(segments, start + url.length, trailing, shorthand);
      } else {
        pushPlainOrShorthand(segments, start, raw, shorthand);
      }
    } else {
      pushPlainOrShorthand(segments, start, raw, shorthand);
    }

    cursor = start + raw.length;
  }

  if (cursor < text.length) {
    pushPlainOrShorthand(segments, cursor, text.slice(cursor), shorthand);
  }

  return segments;
}
