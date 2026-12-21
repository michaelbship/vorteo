### Fixes

- Made prose question auto-extraction opt-in (`questionExtraction.enabled === true`), enforced lean tool-less extraction with close-aware concurrency slot retention, excluded import-held threads from both prose extraction and supervisor question triage, and documented `COMPAT(questionExtraction)`.

## Maintenance review

Wave 4 (`mega/questions`, PR #1124) unstacked onto Wave 3 without Theme PR #1115. Flips `questionExtraction.enabled` default in `bootstrap.ts` to opt-in (`=== true`), passes `lean: true` and `toolAccess: "none"` with `supportsToolLessLaunch` provider filtering and `failedCloses` slot retention in `prose-extractor.ts`, skips `importHold` threads in `scheduleProseQuestionExtraction` and `isEligibleQuestionSupervisor` (`escalation.ts` / `agent-manager.ts`), and documents `COMPAT(questionExtraction)` in `docs/protocol-compatibility.md`.
