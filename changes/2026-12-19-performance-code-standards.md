### Maintenance

- Bring the performance changes in line with the coding and testing standards. One behaviour changes: when the session-host status read fails, the boot status answers 500 instead of reporting nothing, and the app falls back to the full refresh.

## Maintenance review

A review against `docs/coding-standards.md` and `docs/testing.md` found departures in this change set; all are fixed here.

Production code:

- New functions with a boolean, an optional or four positional arguments take one object: the providers snapshot flush, the panel's admin-detail decision, the owner request sender, page attention, the hourglass sand loop, bundled notes and the boot-attention queue check.
- The coordinator's boot status no longer turns a failed session-host status read into null. The request answers 500, and the app's existing fallback, the full refresh, applies.
- The startup owner reads abort with a typed `InstallationRequestTimedOut`.
- Casts are removed:
  - the page-attention clock is generic over its timer handle;
  - embedded frames are found by narrowing;
  - the date parser passes its input to the `Date` constructor through `Reflect.construct`, the same input as before.
- Inline shapes are named: `BootAttentionInput`, with dismissals typed from the protocol's `HealthDismissal`, and `ResolvedAppearanceInput`.
- The initial appearance read catches only `JSON.parse` and moves to `appearance/initial-settings.ts`.

Tests:

- The mocked appearance provider render test and a test that read `index.html` as text are removed. The initial appearance read is tested directly.
- The language provider gains `LanguageGate`, tested in a real browser with an i18next instance whose download the test holds back, without module mocks or spies.
- The lazy panel test runs as a browser test.
- The badge-count race test uses a delaying registry subclass instead of a spy.
- Weak assertions now check values: an `ECONNRESET` code, an overlay layer element, a response type, and the cookie name.

The inventory needs no change. README overview and onboarding are unchanged.
