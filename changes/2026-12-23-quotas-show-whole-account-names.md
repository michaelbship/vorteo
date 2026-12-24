### Fixes

- Quotas shows every account name whole again, so two accounts of one provider can be told apart.

## Maintenance review

Scope: `packages/app/src/provider-usage/quota-account-list.tsx` gives the name a wider column, and a line of its own above the lane where the list is narrow. The Quotas window in `footer-quota.tsx` is 80 pixels wider, so the lanes keep their length and stay under the one axis.

A new case in the existing Quotas list test measures the names at both widths. The several-limits inventory entry is updated. README overview and onboarding are unchanged.
