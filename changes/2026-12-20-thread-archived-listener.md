### Maintenance

- The Host can now hear when a thread is archived. Nothing listens yet.

## Maintenance review

`archiveAgentCommand` passes each archived thread's record to a listener keyed by its storage object, just before it returns. An internal agent, which leaves no record, is not reported, and a listener that throws never fails the archive. The listener sits in `thread-worktree-release/listener.ts`, so no constructor or options chain changes. The lifecycle command suite gains three rows. Revised the worktree inventory entry. README overview and onboarding are unchanged.
