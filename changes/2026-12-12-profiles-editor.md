### Features

- Settings › Profiles edits the installation's shared profile list: one list for every provider, split into multi-model and single-model profiles. Each profile shows its models in order, top first, with each model's permissions and speed, plus whole-profile details and Make default. Settings search finds it, and the composer's "Edit profiles" shortcut opens it.
- Adding a model offers one choice per provider type, so the account order decides which account runs it. A model added to a profile opens its own editor empty.
- "Edit details" saves only the profile-wide fields the owner changed, so untouched fields keep what they had and no default gets pinned. A save never overwrites another app's change to the same profile.
- The editor wraps at phone width and names providers by their labels.
- Profile editing has one home on an installation. A provider's page lists its profiles read only, every model in order, with "Edit in Settings › Profiles"; "Model defaults" stays on the provider page. Search no longer offers the per-provider editor's rows there.

### Fixes

- Settings › Profiles was hidden on every installation, and the editor was mounted only where it could not load its data. It now opens on an installation; a plain daemon keeps the per-provider editor there.

### Known limitations

- per-provider-editor-older-coordinators: on a coordinator without the shared list, Settings › Profiles says so and links to Providers, where the per-provider editor stays editable as the only editor there.
- demo-library-always: the demo coordinator returns the shared list without checking the request header, since its routes see no headers.

## Maintenance review

App only: the editor uses the owner profile-list route and header added with the shared profile list, and older apps keep the per-provider editor, whose saves the coordinator merges without dropping models. Pure edits, the request client and the route-level Settings walkthrough carry tests. The "One shared profile list" inventory entry now names the editor. README overview and onboarding are unchanged.
