import { isHttpUrl } from "@/utils/http-url";

export type LinkedTextSegment =
  | { kind: "text"; start: number; text: string }
  | { kind: "link"; start: number; label: string; href: string };

// Matches either an explicit Markdown link `[label](https?://...)` or a bare `http(s)://...` URL.
// Balanced parenthesized segments inside URLs stay included; trailing sentence punctuation is
// trimmed below so URLs at the end of clauses keep punctuation outside the clickable link.
const URL_CHAR = String.raw`[^\s<>()"'\x60]`;
const URL_PAREN_GROUP = String.raw`\(${URL_CHAR}*\)`;
const URL_BODY = String.raw`https?://(?:${URL_CHAR}|${URL_PAREN_GROUP})+`;
const LINK_TOKEN = new RegExp(String.raw`\[([^\]\r\n]+)\]\((${URL_BODY})\)|(${URL_BODY})`, "g");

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

/**
 * Splits user-facing prose into plain text and safe `http:`/`https:` link segments.
 * Preserves exact text when no valid HTTP(S) URLs are present.
 */
export function splitLinkedText(text: string): LinkedTextSegment[] {
  if (!text) return [];
  if (!text.includes("http://") && !text.includes("https://")) {
    return [{ kind: "text", start: 0, text }];
  }

  const segments: LinkedTextSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(LINK_TOKEN)) {
    const start = match.index ?? 0;
    const raw = match[0];
    if (start > cursor) {
      pushText(segments, cursor, text.slice(cursor, start));
    }

    const mdLabel = match[1];
    const mdHref = match[2];
    const bareCandidate = match[3];

    if (mdLabel !== undefined && mdHref !== undefined) {
      if (isHttpUrl(mdHref)) {
        segments.push({ kind: "link", start, label: mdLabel, href: mdHref });
      } else {
        pushText(segments, start, raw);
      }
    } else if (bareCandidate !== undefined) {
      const { url, trailing } = trimTrailingUrlPunctuation(bareCandidate);
      if (isHttpUrl(url)) {
        segments.push({ kind: "link", start, label: url, href: url });
        pushText(segments, start + url.length, trailing);
      } else {
        pushText(segments, start, raw);
      }
    } else {
      pushText(segments, start, raw);
    }

    cursor = start + raw.length;
  }

  if (cursor < text.length) {
    pushText(segments, cursor, text.slice(cursor));
  }

  return segments;
}
