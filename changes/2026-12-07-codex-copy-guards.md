### Fixes

- **Continue in a copy** is refused for threads Vorteo governs (Factory, controller-managed, daemon-owned or internal threads) and for a saved conversation from another provider, inside the same lock as the copy. A thread Vorteo already has open, or one with no saved conversation, now gets a plain answer instead of a silent success, and only the thread's saved session changes when the copy lands, so anything saved during the copy is kept.

## Maintenance review

The inventory entry "A Codex thread another program holds" is unchanged; these are server-side guards behind its existing description. From an independent review.
