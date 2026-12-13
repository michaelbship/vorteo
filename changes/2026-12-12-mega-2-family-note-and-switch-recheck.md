### Fixes

- A Claude account whose only usage reading is one model family's last limit message no longer shows the whole account at 0% in the profile picker. The badge shows no percentage, and the account's line names the family that is out and where the reading came from.
- The Quotas card no longer lists a provider that was switched off while the daemon was still checking a Claude Host sign-in for the same request.

## Maintenance review

Group fix for two interactions between members. The account badge (48) now treats a family window that comes from a limit message (96-core) as saying nothing about the other families, and keeps the "From last limit message" note when the family shows only as a model note. The usage list reply rechecks the provider switches (cli-C) after the Host sign-in diagnosis (#760) and the Automatic preview, with no await before the response, and previews Automatic once more from the list it sends. Covered by one quota-reading case and one catalogue case; the usage inventory paragraph is updated in the group's final commit. README overview and onboarding are unchanged.
