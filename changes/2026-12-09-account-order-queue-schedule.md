### Features

- Ordinary queued messages and scheduled runs on an existing thread follow the saved account order before their quota check would hold them. The thread records the move and its reason before the destination account's first reply.

## Maintenance review

The account-order inventory records the queue and schedule entry points. Limit-stop recovery and governed or new-thread schedules remain separate work.
