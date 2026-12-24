### Interface

- No change in the app. Two Quotas tests expect what the page can show.

## Maintenance review

Scope: `provider-usage/quota-account-list.browser.test.tsx`. Browser tests replace the drawing library with an empty stand-in, so a lane's reset pin is never in the page; that check is gone and the reset events stay covered in `runway.test.ts`. The sample account with only an observed limit says when the limit lifts, not when the account is back. No behaviour, inventory entry or README text changes.
