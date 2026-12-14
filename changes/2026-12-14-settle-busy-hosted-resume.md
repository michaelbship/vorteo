### Fixes

- Clear a tentative session-host owner claim when another program holds the Codex conversation open. The app still reports the busy session and lets you try again once the other program releases it.

## Maintenance review

Updated the Codex writer-lock recovery inventory. A confirmed host refusal goes through the existing owner-claim cleanup before the busy error reaches the app. The regression test uses the session-host protocol with a simulated busy response and verifies the on-disk owner record is cleared.
