### Changed

- Restricted model gateway binding, projection, admission, key delivery, and missing-key checks strictly to the Home Host so gateway API keys are never delivered to legacy Dev containers (while keeping keyless withdrawal active to scrub any stale Dev copy and avoiding spurious `account_binding_unavailable` errors on legacy Dev).
- Removed Dev container runtime/labels and multi-environment copy from Settings > Providers > Model gateways and removed the `Available in: Host and Dev` row from Settings > Profiles.
- Updated gateway docs and change notes to reflect Home Host-only gateway keys.

## Maintenance review

Aligns PR #1027 with the Home Host credential custody and Workers-only direction without changing wire schemas or breaking legacy Dev installations. Paid usage defaults remain unchanged as requested.
