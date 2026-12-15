### Fixes

- When Claude reports a limit for one model family, such as Fable, the quota gate keeps other known families on that account eligible to run. Account-wide limits still hold every model. Automatic Claude continuations wait for normal quota admission. A stop without reset evidence uses the one-hour fallback, after which waiting continuations in that family are eligible together.

## Maintenance review

Updated Quota stops and schedule admission and Usage beside account selection in the customizations inventory. The daemon records explicit Claude model-family scope for live stops, persisted holds and setup-token usage readings. The optional protocol field and capability preserve compatibility with older clients and existing holds. Focused tests cover conflicting provider hints, mixed scopes, queued admission, team hold persistence and wire parsing. README overview and onboarding are unchanged.
