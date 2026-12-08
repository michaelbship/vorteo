### Features

- Add direct GitHub pull request and issue link pills with inline GitHub icons to Open Questions cards (including the active workspace PR with title and status when available, plus referenced PRs and issues), make inline `#NNN` and `PR #NNN` mentions clickable in question titles, descriptions, and option copy, and format dense Open Question descriptions into cleaner, spaced paragraphs and bullet lists.

## Maintenance review

Added `packages/app/src/open-questions/forge-references.ts` (workspace and same-project sibling remote resolution, PR/issue extraction and deduplication, inline `ForgeShorthand` creation, and `formatQuestionDescriptionBlocks`), extended `LinkedText` with optional `shorthand` support, added `QuestionForgeLinks` / `QuestionForgeSummaryBadge` and `QuestionDescription`, and wired forge context across the per-thread card, global sidebar card, inline timeline question, and expanded All Open Questions modal.
