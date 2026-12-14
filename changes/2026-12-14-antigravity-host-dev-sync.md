### Features

- Add Coordinator-managed Host-to-Dev Antigravity credential synchronization so managed Antigravity accounts sign in once on the Host, project access-only tokens to Dev with verification and idle ACP recycling, and refresh through a Host daemon lease.
- Remove per-environment sign-in controls for managed plugin accounts and fail closed for unsupported OAuth or device-code providers in multi-environment installations.

### Security

- Deny `~/.gemini` paths in Workers `node_transfer` and keep `antigravity-accounts` and `.gemini` token files excluded from guided Dev migration.

## Maintenance review

Built-in `antigravity-signin-*` Coordinator and consumer modules reuse the existing Host-owned refresher, projection journal, atomic 0600 file helpers, and generalized refresh leases. The `antigravityInstallationSignIn` capability and optional `antigravityHostRefresh` coordinator setting preserve mixed-version and rollback compatibility with zero `coordinator.json` migration.
