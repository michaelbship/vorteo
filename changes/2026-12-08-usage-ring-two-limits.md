### Improvements

- The message bar's usage ring shows a Claude model's own limit beside the account's as one ring split in two: the account's limit is the thick left half and the model's the thin right half, with a used-up half in red. The number is the lower of the two while both have room, the account's once only the model is used up, and 0% once the account is used up, since nothing can run. Hovering, or holding a press on a phone, shows both and when a used-up one is back; a tap still opens the profile menu. The number no longer touches the ring at 1x, and a reading that is not current is dimmed instead of marked with an asterisk.

## Maintenance review

Revised "Usage beside account selection" in the customizations inventory (both copies). Interface only: `quotaReading` also returns the model's own window at any level and the account's window; `ring-reading.ts` holds the number, spoken label and detail rules; the two-rings drawing considered alongside is removed; the held press lives in a small `useRingDetail` hook in `preset-controls.tsx`. README overview and onboarding are unchanged.
