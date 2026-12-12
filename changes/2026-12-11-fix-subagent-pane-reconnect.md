### Fixes

- A sub-agent conversation opened while the host was disconnected now loads its history once the connection returns. Before, it stayed empty until the sub-agent wrote more output, which a finished sub-agent never does.

## Maintenance review

Reconnecting now asks each open sub-agent pane on that host for its history once, alongside the existing re-list of its parents; panes on other hosts and closed panes are left alone. The feature inventory, README overview and onboarding are unchanged.
