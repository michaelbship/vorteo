### Fixed

- Show one **Advanced** group at the end of the Agents settings section. The terminal agent hooks toggle moved out of its own Advanced group under Terminal profiles and now sits with Metadata generation; search and links to the hooks row open the shared group.

## Maintenance review

- Scope is limited to `packages/app/src/screens/settings/host-page.tsx`, `installation-sections.tsx`, the hooks entry's pane in `packages/app/src/settings-catalog/catalog.ts`, and the one packaged end-to-end case that opens the hooks card.
- No wire, protocol, persistence, or daemon changes; the setting and its test ID are unchanged.
- Verified with `catalog.test.ts` and `search.test.ts`, lint on the touched files, and the app typecheck. The packaged end-to-end spec was edited but not run locally.
