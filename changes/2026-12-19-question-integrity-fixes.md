### Fixes

- An answer applies only to the version of the question the owner saw. If the question changes, the owner sees the new version before answering.
- Retrying the same answer and photos preserves its queue position and repairs delivery after an error.
- Agent-requested workspace archives refuse while an open question remains on a member thread. The archive also preserves the refusal for held imported threads.
- Only the recorded creator reviews a subagent's questions. Asking the same question for the owner or adding pictures passes it on, and answering a closed subagent's question returns the saved answer.
- The prose check makes at most one model call and recognizes full-width and Arabic question marks. It leaves recommendations unset when it cannot infer a choice.

## Maintenance review

The question store verifies version fingerprints on write and refuses new questions during a guarded archive. The tools retain their existing wording and catalog size limit. Retried answer photos reuse captured attachments and enforce the upload directory boundary. Answer delivery keeps the queue's commit hook for owner attribution, with or without photos. Protocol compatibility and the feature inventory describe these guarantees. Existing model, provider catalog, escalation and archive suites cover the changed paths, along with the fingerprint round-trip and answer-media cases.
