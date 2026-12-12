### Maintenance

- Merged the owner command change's reviewed head into the Run on a command block change.

## Maintenance review

Merged #836's head `f2758e3df` into the Run on a command block branch: daemon credentials are kept out of owner commands, the submission UUID fixture is allowlisted, and the owner command tests no longer depend on the host profile. The only conflict was the two adjacent entries in `docs/vorteo-customizations.md`; #836's owner command entry is taken as it stands, and the Run entry now says a reply's command runs through the same daemon path, so it gets the same environment without credential-named variables. A reply's run goes through the same `OwnerCommandService.run` as a `!` line, which now builds its environment with `ownerCommandEnv`; the origin only changes the receipt and the record's note.
