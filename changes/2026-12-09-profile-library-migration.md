### Features

- Added version 2 profiles. A profile can list several acceptable models in order, and each model keeps its own permissions, effort and speed. The new pure migration builds one installation-wide profile list from the per-provider profiles and local daemon profiles. Every profile keeps its ID and settings. Profiles that named no model still inherit one, and IDs recorded by older threads and callers still resolve. Neither stored list changes yet.

## Maintenance review

The version 1 fields mirror a profile's first model, so older readers keep launching it. Storage for the new list, the new-thread picker and the Settings editor follow in later changes.
