### Fixes

- The profile form's "When to use" hint says "another thread", and it is translated.
- A slash command on a thread that is gone reports "Thread not found" instead of "Agent not found", and the message is translated.
- "None (grey)" in the project colour picker is translated.

## Maintenance review

Scope: three texts in `packages/app/src` that #1123 and #1133 added to the language files while the screen kept its own copy in the code. All nine languages already have the entries. The browser test helper for the profile form follows the new hint.

No inventory entry is affected. README overview and onboarding are unchanged.
