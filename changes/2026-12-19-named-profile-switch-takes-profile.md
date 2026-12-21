### Changed

- A thread put on a saved profile of the same provider family now runs with the saved model, permissions, effort and features. The picker keeps the thread's effective value wherever the profile leaves a supported mode, effort or feature unset. Such a switch can widen or narrow the thread's permissions.
- The switch checks the access limits of the agent that started the thread and the agent requesting the switch, including when the owner chooses a profile from the picker.
- Moves with no profile chosen (usage rollover, account order, worker recovery) keep all of the thread's settings, as before. Switches to another provider family keep their mapping.

## Maintenance review

- Server: one function decides what a named-profile switch takes (`namedProfileSwitchSettings`); the switch command reads its result. Features follow the same order, with access features off and features outside the access table refused when neither side sets them. The access ceiling that judges profile updates now also judges named-profile switches (`profileSwitchCeilingRefusal`). Two existing switch tests that relied on the old rule keep their purpose with a profile that sets no mode. Case table added to the switch tests. Inventory and the presets guide updated. README overview and onboarding are unchanged.
- A switch onto a model with a feature outside the access table that neither the thread nor the profile sets is refused, so an unknown setting never turns on by default.
- The ceiling check returns at once when a switch keeps the thread's own settings.
- Switch tests distinguish a creator or caller ceiling refusal from other incompatible targets.
- The model precedence test verifies that a named profile's model wins when the switch also names a model.
- A same-family switch keeps explicit settings from the named profile when the target publishes no feature definitions. Those settings still count toward the creator and caller access limits.
