### Fixes

- Choose profile has a margin around its contents, a smaller title with equal space above and below, no numbered circles on the column headings, a normal-sized Apply button, and Manage profiles as a quiet button on the same baseline. The usage reading in the Profile card sits clear of the card's corner.

## Maintenance review

- Scope is layout in `packages/app/src/agent-profiles/account-preset-menu.tsx`. No behaviour, protocol or server change.
- The numbered circles are no longer drawn. The spoken labels keep the step order ("3. Profile"), which the picker's end-to-end specs select by.
- Verified: app typecheck and lint. Not checked in a browser by me; the owner reviews it live.
