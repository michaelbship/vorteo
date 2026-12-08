### Fixes

- A conversation brought in from Claude Code or Codex continues on the model and reasoning level it last used, read from its own session file, when the provider still offers them, instead of the default model. When the file recorded neither, or the model is no longer offered, the thread runs the default and says so.

## Maintenance review

Added the Imported conversations keep their own model and level entry to the customizations inventory and the `agentDefaultModel` capability to the protocol compatibility guide. Daemon and protocol only: the optional snapshot field `defaultModelId` is advertised by the new capability, and the interface that marks a default ships separately. Only the last model, effort and their ids are read from session files, after the provider's private-session check; nothing is logged or sent. Recorded settings are checked against the provider's catalog with the same match profile switching uses, which now shares it. The Claude field names were observed in invented conversations recorded by Claude Code 2.1.330 for the import fixtures. Threads imported earlier are not repaired here; that is a separate change. One test per provider with invented fixtures, including an id that must not name a file, and one import test, each failing before the change. README overview and onboarding are unchanged. Source only; not installed.
