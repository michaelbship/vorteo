### Maintenance

- Merge main's provider continuity changes into Codex thread recovery.

## Maintenance review

Two conflicts, each two additions side by side, both kept: the agent manager keeps the native copy methods beside main's refresh of an archived import's settings, and the provider registry passes both the native copy fork and main's conversation settings reader to the provider. Together the two sides took the hosted client's forwarding function past the lint complexity limit, so its native session operations (archive, restore and the native copy fork) now come from a small helper; behaviour is unchanged. Every turn start and steer still goes through the owner command hand-off. Main's provider continuity entries arrive with their own inventory updates; the Codex recovery and owner commands entries are unchanged.
