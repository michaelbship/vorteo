### Fixes

- A sub-agent tab closed and reopened shortly after it was first labelled is labelled again at once instead of after a wait of up to five minutes, and a label write that failed while offline is retried within ten seconds of the connection returning.

## Maintenance review

Client-only correction to the open-tab label writer, found in review before delivery, with one added case in its existing suite; the feature inventory, README overview and onboarding are unchanged.
