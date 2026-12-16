### Fixes

- Agents can distinguish a Mac on external power at its charge limit from one running on battery. Node status reports whether the queue is actually paused for battery power.

## Maintenance review

The optional power reading travels from the Node through the Host to agents. Older Nodes remain compatible. Failed readings report an unknown source while preserving the scheduler’s last decision. Existing tests cover a Mac at its charge limit, battery operation, probe failure and remote status.
