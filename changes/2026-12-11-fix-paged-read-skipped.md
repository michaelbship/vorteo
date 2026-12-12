### Fixes

- An agent hidden for a moment while a window paged its agent list, for example while its workspace was briefly archived, was left out of that read and stayed missing after a reconnect even once it was back, until the window read the whole list again. The daemon now sequences each agent a page skips again, so the next resume returns it, or its removal when it is still gone.

## Maintenance review

Scope: the daemon's paged sequenced agent reads and which agents a later changes-only read returns; wire formats and cursors are unchanged. The feature inventory, README overview and onboarding are unchanged.
