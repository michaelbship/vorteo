### Fixes

- A turn the live stream opened before an agent list read began (for example before a dropped connection) was kept over the newer pages of that read, so an agent could show as running until the read finished. Only turns streamed after a read requests its first page are kept over its pages now.

## Maintenance review

Scope: the app's agent directory store during paged reads. The feature inventory, README overview and onboarding are unchanged.
