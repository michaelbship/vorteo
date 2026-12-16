### Fixes

- The Dev migration wizard shows elapsed time, record counts and bytes copied as the move runs. Large imports can continue past 15 seconds while they make progress.

## Maintenance review

Reviewed progress reporting from the migration engine through the coordinator to the wizard. Startup checks for stalls between records and retains file, byte and item limits. Verification still requires a matching applied receipt with no skipped items.
