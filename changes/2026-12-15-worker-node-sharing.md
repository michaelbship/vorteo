### Features

- Choose profile now shows when a parent limits Node access. Owners can manage a detached thread independently and share selected Nodes with its current and future direct workers.

## Maintenance review

The Host checks the existing owner session gate and matches both the original creator and current parent before granting worker access. A grant preserves certificate pins. The new controls require a Host that advertises worker sharing.
