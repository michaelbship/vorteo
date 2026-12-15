### Fixed

- The legacy Dev migration wizard no longer sends the owner to Docker to stop the container. With the container running, **Move data to Host** asks for confirmation (naming any Dev agents that will be interrupted), then the Host stops the container by ID and copies its data. Deleting the container stops it the same way, and keeping it as a Node starts it again when it was stopped.
- After the Dev container is removed, the wizard offers **Quit Docker**. The Host quits Docker Desktop on macOS only after confirmation, only for a Docker Desktop engine, and only when no other container is running.

## Maintenance review

- Scope: `packages/protocol/src/dev-environment.ts`, `dev-environment-lifecycle.ts` and `dev-environment-docker.ts` under `packages/server/src/server/execution-installation`, and `packages/app/src/screens/settings/dev-migration-wizard.tsx`.
- Wire: additive only. New optional request fields `confirmStopContainer` and `confirmQuitDocker`, a new `quit-docker` action, and optional status capabilities `stopContainer` and `quitDocker`. The request schema is strict, so the app sends the new fields and action only when the Host advertises the matching capability; against an older Host the wizard keeps its previous behaviour.
- Without the owner's confirmation the Host still refuses to copy from a running container, and it still never force-removes a running container or deletes a volume.
- Verified with `dev-migration.test.ts` (confirmed stop by container ID, no stop without confirmation, Docker quit refused before removal and while another container runs), `dev-environment-lifecycle.test.ts`, `dev-migration-wizard.test.ts`, and server and app typechecks. Not exercised: a real Docker engine, the macOS quit request, and the restart of a stopped container before conversion.
