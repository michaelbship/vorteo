### Features

- The Build queue card has a Full page button that shows every computer's running and waiting jobs on one page.

## Maintenance review

`/build-queue` and `screens/build-queue-screen.tsx` reuse the card's timelines, now exported as `BuildQueueEnvironmentList` from `build-queue/card.tsx`; the card's own behaviour is unchanged apart from the new header button. A sidebar row that opens the page belongs with the layout settings and is not included. Four strings are added in all nine languages. No protocol change. Inventory updated; README overview unchanged.
