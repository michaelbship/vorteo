### Fixes

- Reconnect opens the Host sign-in directly. All Factories no longer warns that a retired container is offline, and new workspaces and installations use the Host.
- Open the migration assistant in **Settings > System > Nodes** to move existing conversations or review a pending cleanup. Crew projects need explicit approval before issue agents can run project code on this Host.

## Maintenance review

- Removed container registration, account switching, Factory queue polling and new container provisioning from the normal workflow. Kept stored identities, prior sign-in bindings, recovery receipts and wire compatibility. Existing container migration remains a separate owner action.
- Checked paired and Host-only descriptors, account permissions, pending cleanup, issue claims, saved connections, cached queues and installer adoption. The guided migration engine and its cutover checks are unchanged.
