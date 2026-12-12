### Known limitations

- A new thread started from the workspace setup dialog launches a profile's resolved fields only (account, model, mode, reasoning), not the profile, and records nothing as last used. So a subscription launch there does not clear a remembered gateway. Pre-existing and unchanged by profiles (the installed build sends the same fields); left for one fix behind one door test. (`setup-dialog-records-no-launch`, `setup-dialog-launches-resolved-fields-only`)

## Maintenance review

Note only, no code. Reviewer N2 found that the setup dialog records no launch; reading for it showed the dialog also sends no profileId or accountChosenByOwner, so the daemon does not route its threads (without a profileId it returns the request as sent) and they run on the account the dialog shows. Fixing the recording alone would teach the last-used store launches that ignored the profile, so both stay open together in the loose-ends list.
