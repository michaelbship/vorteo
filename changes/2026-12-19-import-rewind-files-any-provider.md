### Fixes

- A thread brought in from a folder never rewinds files, held or lifted, whichever provider it runs on after a switch. The app no longer offers file Rewind for such a thread.

## Maintenance review

The refusal moved from the Claude provider into the manager's Rewind, before anything is cancelled or queued, and the app clears `supportsRewindFiles` for a snapshot that carries `importHold`. A manager test with a provider that can revert files, and an app snapshot test, failed before the change. No wire or storage changes. README overview and onboarding are unchanged.
