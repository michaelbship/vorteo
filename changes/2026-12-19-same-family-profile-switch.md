### Fixed

- Switching a thread to a saved profile of the same provider family now applies that profile's effort instead of keeping the old thread's, and drops features the target model does not offer (such as a speed tier an older model lacks). The permission mode is still kept as the thread had it, and owner-only or approving features are never switched on by the switch.

## Maintenance review

- Scope: `profile-switch/command.ts`, `create-agent/create.ts` and `agent-manager.ts` (`resolveSameFamilyProfileSwitchFeatures`), with the switch tests. The switch queue and switch-after-the-turn are unchanged; a switch still keeps the thread's Nodes. No wire or stored-data change.
- Not included: carrying a usage-limit rescue context through the same code; it comes with the usage-limit change. Inventory entry added. README overview and onboarding are unchanged.
