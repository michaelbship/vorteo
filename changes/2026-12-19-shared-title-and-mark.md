### Features

- Groundwork: a single-line title that fades at its edge instead of ending in an ellipsis, and a monochrome mark icon. Neither is used yet.

## Maintenance review

Two small interface primitives with no reader in this commit, placed ahead of the layout settings that share them so each setting can be taken or left on its own. `components/ui/fading-single-line-text.tsx` draws one line of text and, on web, masks its trailing edge with an alpha fade only while the text overflows its container; native clips to one line. `components/ui/vorteo-mark-icon.tsx` is the monochrome brand glyph as one SVG path, hidden from assistive technology. No test: neither has behaviour beyond what its first reader's tests cover. Inventory unchanged: nothing is user-visible yet. README overview and onboarding are unchanged. Source only; not published or installed.
