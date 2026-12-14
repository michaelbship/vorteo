const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * A readable name for a model id the catalog does not list, such as a retired model a
 * conversation still records: "claude-opus-4-1-20250805" reads "Opus 4.1" and
 * "gpt-5.1-codex-max" reads "GPT-5.1 Codex Max". Unfamiliar ids stay as written.
 */
export function shortModelName(id: string): string {
  const base = id.trim().replace(/-\d{8}$/, "");
  const claude = /^claude-(?:(\d+(?:-\d+)?)-)?([a-z]+)(?:-(\d+(?:-\d+)?))?$/i.exec(base);
  if (claude) {
    const [, before, family = "", after] = claude;
    const version = (after ?? before)?.replace("-", ".");
    return [capitalize(family), version].filter(Boolean).join(" ");
  }
  const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z0-9]+)*)$/i.exec(base);
  if (gpt) {
    const variant = (gpt[2] ?? "").split("-").filter(Boolean).map(capitalize);
    return [`GPT-${gpt[1]}`, ...variant].join(" ");
  }
  return id;
}
