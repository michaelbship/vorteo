### Fixes

- Naming the program that holds a Codex thread now has one overall time limit, reads the program's whole path (paths with spaces included), caps the name it reports, and recognises Vorteo's own durable session host. The message no longer shows ⌘Q on every platform or states as fact that closing a window is not enough, and it says the thread continues on a copy rather than in a new thread.

## Maintenance review

The inventory entry "A Codex thread another program holds" now says closing only a window may not release the thread; whether it does was not verified. The protocol guide gains a section on the send reply's `refusal` and the copy request. From an independent review.
