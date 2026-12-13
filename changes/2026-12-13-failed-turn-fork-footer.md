### Fixes

- Keep the turn footer (copy and fork controls) on a failed turn whose sole output is an anonymous `[System Error]` notice after a user prompt, without attributing bogus reply timing or model metadata to it, while continuing to exclude out-of-band error notices appended after an existing reply.

## Maintenance review

Restores the fork menu on failed assistant turns with no provider message ID (`assistant-fork-menu.spec.ts:42`) while preserving `#828`'s separation of reply timing/model metadata from trailing and interleaved error notices. No protocol or documentation changes.
