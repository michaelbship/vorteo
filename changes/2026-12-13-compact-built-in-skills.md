### Improvements

- Compacted YAML frontmatter `description` metadata across all 10 bundled and repository skills (`skills/paseo*`, `.agents/skills/release-*`, `.claude/skills/store-screenshots`) to 99–188 characters while preserving trigger phrases and negative boundaries.
- Split `skills/paseo-plugin/SKILL.md` and `skills/paseo/SKILL.md` into lean core routers with conditional `references/*.md` guides so on-demand skill loads stay well within the 500-line / 5,000-token progressive-disclosure budget without dropping technical guidance or safety warnings.
- Added `packages/server/src/server/orchestration-skills/bundled-skills-budget.test.ts` to enforce frontmatter length, XML-free metadata, body line/token ceilings, and `references/*.md` link integrity across all bundled and repository skills.

## Maintenance review

Updated bundled and repository skill metadata and progressive-disclosure structure (`skills/`, `.agents/skills/`, `.claude/skills/`), updated `packages/plugin/src/skill-examples.test.ts` to read the relocated composer pill example, and added a unit budget guardrail test; product runtime behavior, wire protocol, and README onboarding are unchanged.
