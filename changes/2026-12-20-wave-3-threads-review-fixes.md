### Fixes

- Lifted import holds on unloaded stored threads directly without waking provider sessions, pre-filtered and capped host folder probes in folder import listing, and settled pending first-thread naming promises on failed workspace or agent creation.

## Maintenance review

Wave 3 (`mega/threads`, PR #1123) unstacked onto Wave 2 without Theme PR #1115. Adds `AgentStorage.liftImportHold` and updates `AgentManager.liftImportHold` + `Session.handleImportLiftHoldRequest` so batch hold lifts update unloaded threads in storage without calling `ensureAgentLoaded`. Pre-filters untrusted `sourceCwd` labels lexically against allowed destination roots (and skips macOS TCC-sensitive home folders under home fallback) with a 64-probe / 2s budget before calling `WorkingFolderChecker.check`. Adds `settle()` to `pendingFirstThread()` and calls it in `finally` blocks on workspace and session agent creation so failed creates do not leak suspended auto-naming promises.
