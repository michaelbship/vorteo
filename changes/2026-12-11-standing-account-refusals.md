### Test notes

- Send on a new thread whose remembered gateway has since been removed or turned off: the app sends one request, to that account only, as the owner's pick, and shows the daemon's refusal as it is. The mounted test now uses the daemon's own words (feat/profiles-fix-launch 284e3c8e7): "The account you picked (gateway-account-studio) isn't available any more. Pick another account." for a removed account (named by its id, as the daemon no longer knows its label) and "Nixy is turned off." for a turned-off one. Nothing launches on another account.

## Maintenance review

Tests and this note only; no app code changes. The fake daemon in the mounted new-thread test refuses per account, in the texts the daemon commit 284e3c8e7 produces, so the test shows what the owner reads. A removed account named by its id is the daemon's known limitation removed-account-named-by-id.
