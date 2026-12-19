### Fixes

- On web, a theme that declares depth now shows its light cards' soft lift instead of having it clipped.

## Maintenance review

App only (`agent-stream/task-card.tsx`); no protocol, daemon, SDK or storage change; nothing changes for a theme without depth. A task card's animated wrapper clipped on web, so a declared light theme's card shadow, which sits outside the card, was cut off. The wrapper does not need to clip there, because the card's own surface already clips its content. The wrapper now stays unclipped on web only when the theme declares depth; every other case keeps the clip it had. Native is unchanged. No test added: paint only, and the focused card tests pass. README overview and onboarding are unchanged. Source only; not published or installed.
