### Improvements

- Resting the mouse on the usage charts at the bottom of the sidebar shows every account with what it has left and when it resets. A click still opens the details.

## Maintenance review

`provider-usage/footer-quota.tsx` lists the entries of `quotaCellSeries` in the hover instead of the words "Connected accounts". The popover, the charts and the readings are unchanged. One browser case hovers the charts and fails without the change. Updated the "Several limits per account" inventory entry. The README overview is unaffected.
