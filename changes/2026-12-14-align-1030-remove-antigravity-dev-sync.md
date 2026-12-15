### Removed

- Removed the Antigravity Host-to-Dev credential synchronization runtime, coordinator/daemon routes, unshipped `antigravityInstallationSignIn` capability and `antigravityHostRefresh` setting, and app coordinator-sync probes introduced in PR #1030 so Antigravity credentials stay strictly on the Home Host.

### Changed

- Routed managed Antigravity accounts on Home-only installations through the direct Home Host generic multi-account creation and daemon sign-in flow (`genericAccountCreation`), and updated legacy multi-environment gate copy in `add-account.tsx` and `login-panel.tsx` to point to migrating off the legacy Dev container in Settings > System > Workers.

### Security

- Retained Workers `node_transfer` `.gemini` path denial and legacy Dev migration exclusion of `antigravity-accounts` and `.gemini` token files from PR #1030.

## Maintenance review

Aligns PR #1030 with Vorteo's Home Host credential custody and Workers-only architecture while preserving generic multi-account plugin support, Home Host Antigravity isolated accounts, Workers hardening, and protocol AOT freshness tooling. Regenerated protocol AOT validators cleanly.
