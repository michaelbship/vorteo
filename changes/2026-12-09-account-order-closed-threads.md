### Features

- Threads that are not loaded, for example after Vorteo restarts, now follow the saved account order too. A saved usage-limit stop or a schedule held on a closed thread moves to the next eligible account once it has room, with one continuation and the reason recorded before the first reply.

## Maintenance review

Closed threads are checked from their saved record and load only when the order would really move them, at most once per stop or schedule hold. Governed and new-thread schedules remain separate work.
