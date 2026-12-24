### Improvements

- Quotas has an Open Usage link again, so the Usage page can be reached.

## Maintenance review

Scope: `packages/app/src/provider-usage/quota-footer.tsx` links to the Usage screen. The sidebar's Quotas window closes before the screen opens, and on a phone the sidebar closes too. The Usage screen itself is unchanged.

The existing Quotas list test covers the link and the order of closing and opening. The quota pace inventory entry is updated. README overview and onboarding are unchanged.
