### Fixes

- Importing a conversation no longer leaves a hidden thread behind when Vorteo cannot save it. Before, the thread stayed loaded after the import failed and was saved later into the project the import had just removed, so it sat in no project and the conversation could never be imported again.

## Maintenance review

Agent manager only. When an import's registration fails after its thread is loaded, the import now unloads the thread without saving it, closes its session and clears any record or timeline written under the import's new id. Creating, resuming, reloading, switching profile and restoring threads keep their current behaviour. The inventory has no entry for the single import's failure handling, so no entry changed. One test in `agent-manager.test.ts` fails before the fix. The in-memory clean-up, including the tool policy set before registration, runs before any storage read, so a storage error cannot skip it. README overview and onboarding are unchanged. Source only; not installed.
