### Fixes

- A waiting agent instruction change now sits inside the sidebar's Open questions card, under its heading and in its count, even when no agent question is open. Before, it appeared below the card, or alone without a heading.

## Maintenance review

Interface only. The entry moves from trailing content below the card into the card as its first item, and into the expanded All open questions view's leading items. `globalOpenQuestionCount` takes the number of waiting instruction changes, so the card shows and counts them; the count's accessible label names them. The "Install Vorteo" update item is unchanged and stays below the card. Tests: a case in `global-model.test.ts` for the count, and one in `installation-update.browser.test.tsx` showing the card with its heading holding the entry when no agent question is open; both failed before the change. Updated the System status and restart controls inventory entry. README overview and onboarding are unchanged. Not installed.
