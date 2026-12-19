### Changed

- Deleting a profile that other profiles or defaults use can be previewed first: the preview names every default that changes and every profile that loses one of its helper profiles. The delete must match that preview. A profile left with no helper profiles gets an explicit empty list, so it never inherits a wider choice.

## Maintenance review

- Server and protocol only: owner-only `delete-preview`, `delete` and `undo-delete` behind the owner gate, the `preserveWorkerSettings` list option and a private recovery record written before any change, gated by `COMPAT(profileUnlink)` and documented under Owner-confirmed profile deletion. The undo route has no caller yet; it is server groundwork for an Undo control.
- The editor that offers deletion comes in the next change. Tests: unlink and recovery cases in the coordinator list tests, front-door routing. Inventory entry comes with the editor. README overview and onboarding are unchanged.
