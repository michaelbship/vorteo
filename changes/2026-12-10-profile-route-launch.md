### Features

- A new thread on a multi-model profile starts on the first of the profile's models, in its order, that an account in the owner's order can run now; within a model, accounts are tried in the owner's order. The chosen model's own permissions and speed apply. When no account can run any of the profile's models, the launch holds with a reason the owner can read, for example "No account can run Planner right now. Opus: Work and Home are out. Sonnet: Work is out. Earliest reset: 7:00 pm." It never falls back to account defaults or the default profile.
- A model gateway is used only when the profile names that gateway; it is never picked as "an account that offers this model".

### Known limitations

- single-model-profiles-unrouted: single-model profiles still launch as before on their own provider. Accepted because routing them would change where every existing profile launches. To close: decide with the owner, then route them through the same resolver.
- profile-codex-payer (decision pending): whether a profile may start a Codex account without the owner picking it is one policy value, set to today's direct-launch rule ("quota-gate") until the owner answers; "no-credits" and "pinned-only" are ready and tested.
- An account without a usage reading is not chosen automatically ("unmeasured"), as with the mover.

### Test notes

- A server-side demo runs the real facts reader and resolver with synthetic accounts, catalogs and usage readings: the first model out everywhere starts the second; the first out on one account moves to the next account; everything out holds with the readable text and keeps the machine facts on the error.
- The wall between profiles and the account-order mover is a snapshot of the mover's rows for an existing Claude thread, written with these changes set aside and unchanged with them in. The mover's own tests run unedited.

## Maintenance review

Profile routing reads its own account facts (profile-facts.ts) and is called only when creating a new agent, so it never moves an existing thread. The mover's file changes only by exporting three provider-neutral helpers. The decision whether a profile may use an account without the owner choosing it lives in one function with one test table.
