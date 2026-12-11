### Fixes

- A shared profile that names no model of its own now stays "inherit" in the profile list, even when its provider's per-provider settings name a default model. The list no longer copies that default model into the profile, so a new thread's profile route treats it as inheriting (it runs on the chosen account's own model, under the pay-per-use rule) instead of as pinned to that model. Launches still resolve the provider's default model as before. The list now shows such a profile as inherit. A model the owner pins that equals the provider's default model also looks inherit, as it was already stored (`profile-pin-equal-to-default-stored-as-inherit`).

## Maintenance review

Profile list migration only (`profile-library-migration.ts`); existing lists are corrected on the coordinator's next reconcile, and the per-provider settings older builds read are unchanged.
