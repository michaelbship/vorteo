### Fixes

- A confirmed profile list save whose list could not yet be written to `library.json` can no longer be lost by a later save. Before any later profile save, the coordinator first writes that list to `library.json`; if it still cannot, the later save is refused with a clear sentence (`code: "profile_list_not_saved"`, answered 503) and nothing is written, so the pending record stays the one recoverable copy. Starter profiles and consolidation wait meanwhile.

## Maintenance review

Review round 3 for the shared profile list: coordinator profile service and its error mapping, plus the `COMPAT(profileLibrary)` paragraph in `docs/protocol-compatibility.md`. The new 503 refusal reaches only owner profile saves while a confirmed list is not on disk; older apps show its sentence as they show other save errors. Tests: both later-save sequences from the review, each followed by a restart, in `profiles/library.test.ts` (failing first). README overview and onboarding are unchanged.
