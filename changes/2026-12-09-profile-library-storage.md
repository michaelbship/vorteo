### Features

- The coordinator keeps the installation-wide profile list in its own file next to the shared profiles. It builds the list from the per-provider profiles once and keeps it up to date. Saves from older apps merge back into the list, so a profile's further models, the list order and the default survive. Daemons that ask for the list receive it with installation admission and hold it in memory. A launch by an earlier profile ID that the per-provider lookup no longer knows now resolves through the list.

## Maintenance review

Gated by the `profileLibrary` capability: a daemon query flag on admission, an owner-client header on the profile routes, and a daemon feature flag. Older daemons and apps receive exactly what they did before. The daemon never writes the list to its config file, because an older daemon refuses unknown keys there. Which profile a new thread starts with is unchanged.
