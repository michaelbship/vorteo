### Improvements

- The Hour view in Quotas works with the Strata themes' two-line account rows, and its lanes mark each reset with a pinned line as the Week view does.

## Maintenance review

Merge of pull request 1166 and its follow-ups with the Hour and Week views. Only `quota-account-list.tsx` and `quota-footer.tsx` clashed. The Strata themes get whole-name rows in both views, the other themes keep one line per account with the wider trailing column in a wide list, and the Week note gains the pinned-line sentence. README overview and onboarding are unchanged.
