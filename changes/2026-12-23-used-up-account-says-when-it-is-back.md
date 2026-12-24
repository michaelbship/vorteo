### Improvements

- The short label of a used-up account says when it is back, in the profile menu and in the narrow Quotas list, instead of only "Out".

## Maintenance review

Scope: `packages/app/src/provider-usage/multi-limit.ts` keeps the return moment and `multi-limit-badges.tsx` shows it. Where the text beside the badge already names the moment, the badge still says Out. The narrow list shows it to the hour; the detail on hover keeps the minutes.

The existing model and strip tests cover it. The several-limits inventory entry is updated. README overview and onboarding are unchanged.
