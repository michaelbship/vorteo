### Maintenance

- The logic of the Bring in conversations sheet, ahead of its screens: what a choice includes, the Check step's picture from the Host's dry run, what Start sends (exactly the conversations that dry run planned, without those in new projects the owner leaves out), and the run's attempts, lost connections and Done summary. It lives in a pure model and a reducer, with unit tests for the transitions that went wrong in review: a late answer for an earlier attempt, a second press, a dropped connection, and which conversations Try again may resend.
- The sheet header gains an optional progress bar for multi-step sheets.

## Maintenance review

No user-visible change; the screens that use this follow in the next commit, so the customizations inventory is unchanged here. README overview and onboarding are unchanged. Source only; not installed.
