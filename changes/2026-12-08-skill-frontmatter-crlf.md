### Fixes

- Skill frontmatter with Windows line endings is read as Claude reads it: the lenient retry quotes nothing, so the skill stays unreadable and is named by its folder. Before, Vorteo could read a different name from the one Claude answers to.

## Maintenance review

Security correction to the unreleased frontmatter retry, from an independent review: the retry now splits lines on `"\n"` only and keeps the last line's ending, matching Claude's block. The new policy test gains a CRLF case that failed first. Inventory and skill library guide unchanged; their wording already says frontmatter is read as Claude reads it.
