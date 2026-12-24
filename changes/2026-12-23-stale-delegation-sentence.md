### Fixes

- Threads that were told delegation is disabled under the old empty-list rule stop being told so after the update, wherever that sentence sits in their instructions. Earlier it was removed only when it came last, which missed threads that had switched profile.

## Maintenance review

`withoutStaleDelegationOff` now removes the frozen "Delegation is disabled for this thread." sentence when it stands as its own paragraph at the start, in the middle or at the end of a thread's instructions, and leaves the rest untouched. A profile switch appends its handoff after the sentence, so the earlier end-only match missed those threads. The sentence stays when the frozen profile has `delegation: "off"`. When nothing else is left the prompt is passed as an explicit `undefined`, so a resume cannot fall back to the provider's stored copy. Launch rules and worker links are unchanged. README is unchanged.
