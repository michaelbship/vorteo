import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SKILL_ROOTS = ["skills", ".agents/skills", ".claude/skills"] as const;

const MAX_DESCRIPTION_CHARS = 250;
const MAX_BODY_LINES = 500;
const MAX_BODY_AGY_TOKENS = 5000;
const XML_TAG_PATTERN = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^>]*)?\/?>/;
const REFERENCE_LINK_PATTERN = /\[[^\]]+\]\((\.?\/?references\/[^)#\s]+\.md)(?:#[^)\s]*)?\)/g;

interface DiscoveredSkill {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly skillDir: string;
}

function discoverSkills(): DiscoveredSkill[] {
  const seenRealPaths = new Set<string>();
  const discovered: DiscoveredSkill[] = [];

  for (const rootRel of SKILL_ROOTS) {
    const rootAbs = path.join(REPO_ROOT, rootRel);
    if (!existsSync(rootAbs)) {
      continue;
    }

    for (const entry of readdirSync(rootAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }
      const skillFile = path.join(rootAbs, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) {
        continue;
      }
      const realSkillFile = realpathSync(skillFile);
      if (seenRealPaths.has(realSkillFile)) {
        continue;
      }
      seenRealPaths.add(realSkillFile);
      discovered.push({
        relativePath: path.relative(REPO_ROOT, realSkillFile).replaceAll(path.sep, "/"),
        absolutePath: realSkillFile,
        skillDir: path.dirname(realSkillFile),
      });
    }
  }

  return discovered;
}

function splitFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) {
    throw new Error("Missing YAML frontmatter delimited by ---");
  }
  const parsed = parseYaml(match[1]!);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Frontmatter did not parse to a YAML mapping");
  }
  return {
    frontmatter: parsed as Record<string, unknown>,
    body: match[2]!,
  };
}

const SKILLS = discoverSkills();

describe("bundled and repository skill budgets", () => {
  it("discovers all bundled and repository skills", () => {
    expect(SKILLS.length).toBeGreaterThanOrEqual(10);
  });

  for (const skill of SKILLS) {
    describe(skill.relativePath, () => {
      const content = readFileSync(skill.absolutePath, "utf8");

      it("has valid frontmatter with concise, XML-free name and description", () => {
        const { frontmatter } = splitFrontmatter(content);
        const name = frontmatter.name;
        const description = frontmatter.description;

        expect(typeof name).toBe("string");
        expect((name as string).trim().length).toBeGreaterThan(0);
        expect(name as string).not.toMatch(XML_TAG_PATTERN);

        expect(typeof description).toBe("string");
        expect((description as string).trim().length).toBeGreaterThan(0);
        expect(description as string).not.toMatch(XML_TAG_PATTERN);
        expect((description as string).length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
      });

      it("keeps SKILL.md body within line and token budgets", () => {
        const { body } = splitFrontmatter(content);
        const lineCount = body.split(/\r?\n/).length;
        const agyTokens = Math.ceil(Buffer.byteLength(body, "utf8") / 3);

        expect(lineCount).toBeLessThanOrEqual(MAX_BODY_LINES);
        expect(agyTokens).toBeLessThanOrEqual(MAX_BODY_AGY_TOKENS);
      });

      it("resolves every relative references/*.md link to an existing non-empty file", () => {
        const matches = [...content.matchAll(REFERENCE_LINK_PATTERN)];
        const skillDirReal = realpathSync(skill.skillDir);

        for (const match of matches) {
          const targetRel = match[1]!;
          const resolved = path.resolve(skillDirReal, targetRel);
          const relFromSkillDir = path.relative(skillDirReal, resolved);
          expect(relFromSkillDir.startsWith("..")).toBe(false);
          expect(path.isAbsolute(relFromSkillDir)).toBe(false);
          expect(existsSync(resolved)).toBe(true);
          expect(statSync(resolved).isFile()).toBe(true);
          expect(readFileSync(resolved, "utf8").trim().length).toBeGreaterThan(0);
        }
      });
    });
  }
});
