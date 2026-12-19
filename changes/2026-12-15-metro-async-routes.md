### Improvements

- Load web routes and secondary dialogs as needed. If a dialog fails to download, you can retry or dismiss it without losing your place in the workspace.
- On web, the error screen's Reload now reloads the whole page when the error came from a route file that failed to download, or on a second press after any error; before, it only remounted the app's navigation. A page opened before an update asks for route files the update replaced, and only a full reload fetches the new ones. This is a visible change.

## Maintenance review

This change covers web startup, dialog recovery and the error screen's Reload on web (`navigation/root-route-recovery.ts`, `root-app.tsx`, `components/root-error-boundary.tsx`). Native routes and dialogs keep their synchronous loading, and native Reload still remounts navigation. The inventory gains one review line recording on-demand web routes and dialogs and the full-page Reload; README overview and onboarding are unchanged.
