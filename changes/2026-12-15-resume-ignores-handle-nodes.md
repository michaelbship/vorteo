### Fixes

- Resuming a thread can no longer attach Nodes through the resume request itself. Which Nodes a thread may use now comes only from its stored record.

## Maintenance review

- Scope is `resumeAgentFromPersistence` in `packages/server/src/server/agent/agent-manager.ts` and one test. No protocol change.
- A resume request carries a persistence handle whose `metadata` is a free-form record, and resuming built the thread's configuration from that record first. A request for a session with no stored thread behind it could therefore name Nodes in the metadata and get a thread with them attached, without the registry check or the certificate pin that attaching a Node goes through. This is not a new privilege in itself: any session that may write to a workspace can already create a thread with Nodes, which is validated and pinned, and the docs say so until #525. The defect is the unvalidated, unpinned route.
- Node fields in the handle's metadata are now dropped before the configuration is assembled. Server-built overrides and the stored record are unaffected, so a thread loaded from storage keeps its Nodes as before.
- Verified: one new case, which fails without the change, and the profile-switch, Nodes, agent-manager and agent-loading suites (639).
