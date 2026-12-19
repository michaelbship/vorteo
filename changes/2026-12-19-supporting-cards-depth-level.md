### Fixes

- With a theme that declares depth, the supporting view cards in the card column take the workspace shade.

## Maintenance review

App only (`screens/workspace/supporting-view-cards.tsx`); no protocol, daemon, SDK or storage change; nothing changes for a theme without depth. The supporting view cards (files, changes and the other views shown as cards) were at the default `card` depth level; with declared depth they belong at the `workspace` level. They now pass `depth="workspace"`, which paints only when a theme declares depth. The focused supporting view cards test passes. README overview and onboarding are unchanged. Source only; not published or installed.
