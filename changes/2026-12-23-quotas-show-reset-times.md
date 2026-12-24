### Fixes

- Quotas shows when each limit resets on the closed row again, on desktop and phone, and marks the reset with a line on the lane.

## Maintenance review

Scope: `packages/app/src/provider-usage/quota-account-list.tsx` gives the times a column of their own, and a line below the lane where the list is narrow. `runway-lane.tsx` draws the reset line again, also in the sidebar's small lanes. The Quotas window is 680 pixels wide, so the lanes keep their length. The one-time label helper it replaces is removed from `runway.ts`.

The Quotas list test checks the times and the line at both widths. The several-limits inventory entry is updated. README overview and onboarding are unchanged.
