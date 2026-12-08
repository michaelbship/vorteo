### Improvements

- The message bar's usage ring draws the account's limit thick and the thread's model's own limit thin, as the owner expected, with a used-up limit in red. Its number is the account's room, or the model's when only the account is out, so it no longer shows 0% while either still has room; with nothing left it shows when the account is back. The number no longer touches the rings at 1x, hovering the ring names each limit, and a reading that is not current is dimmed instead of marked with an asterisk.

## Maintenance review

Revised "Usage beside account selection" in the customizations inventory (both copies). Interface only: `quotaReading` also returns the model's own window at any level and the account's window, and a new `ring-reading.ts` holds the number and spoken label rules. Two drawings stay behind `RING_DESIGN` in `remaining-ring.tsx` until the owner picks one; the other is then deleted. README overview and onboarding are unchanged.
