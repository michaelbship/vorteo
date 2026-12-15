### Fixed

- Stop an installation's wind-down from telling the same thread to finish over and over. Some providers deliver the notice as a new turn of their own once the working turn ends; that turn counted as untold, was sent the notice again, and so on until the stop time, which held the restart and filled the conversation with copies. The turn that delivers the notice now counts as told.

## Maintenance review

- Scope: `packages/server/src/server/agent/agent-manager.ts` (restart hold preparation) and one case in `agent-manager.test.ts`.
- After a provider accepts the notice, the next turn that agent begins under the same hold is marked told without another notice; the same holds for a notice delivered on a retry; later turns are told as before, and every told turn is still stopped at its time.
- Verified with the new case, which fails without the change, and the other restart-hold cases in `agent-manager.test.ts`.
