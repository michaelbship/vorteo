### Fixes

- A thread brought in from a folder refuses, while it is held, any request that would copy its conversation into another thread, and takes changes to its model, thinking, features, voice mode or saved config, timeline additions, owner commands, usage-limit resumes and naming requests only from the owner's own app.

## Maintenance review

The hold now classifies every session request that can name a thread as read, manage, owner-only or refused (`HELD_REQUEST_CLASSES`), and treats an unlisted request as owner-only; the class lookup reads the lists in a fixed order, without a cast. A session test walks the inbound protocol and fails on any request that names a thread without a decision. Forking a held thread's context is refused for everyone while the hold stands. No wire field changes; refusals keep the `import_held` code. The trust hold entry in the inventory is updated. README overview and onboarding are unchanged.

Bulk profile updates use the manager's per-thread hold check, whether the request names threads directly or selects them by saved profile.
