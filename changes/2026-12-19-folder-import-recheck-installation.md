### Fixes

- Bringing in chats from a folder checks the installation again when a listing is used, and again, with the listing's age, when a run that waited behind another one starts, so an installation that gained a Dev container, or whose record can no longer be read, refuses the dry run and the import before anything is planned or copied.

## Maintenance review

The folder import checked eligibility only when the folder was listed. The refusal reuses the listing codes `dev_container_present` and `installation_unknown`; no wire field changes. A session test covers both changes for a dry run and a real run. README overview and onboarding are unchanged.
