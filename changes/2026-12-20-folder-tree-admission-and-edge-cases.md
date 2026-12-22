### Fixes

- A set-up or restore from anyone but the owner's app is dropped whole instead of turning into a new folder, a refusal or a rearranged order. A tree edit that changes nothing leaves a sidebar without folders as it was.
- Folder sidebar: removing both folders of a stored loop keeps their threads; a malformed thread entry is dropped and can no longer block a removal; a list for a folder that is gone no longer stops a thread moving, and a thread named twice keeps its place; a removal counts unlisted child folders, and not junk entries, against the limit; a child whose new parent had no room is not made at the top instead.

### Maintenance

- The Host judges a client's structural patch as sent: a mixed one is refused with the typed error before the store, and from anyone but the owner's app a set-up or restore goes whole while a create loses only its records at derived ids. A structural patch beside an empty clear of today's sidebar lists is mixed. The preview never takes a forward from a patch. `sidebarPatchRunsTreeSetup` answers no for a set-up already applied by its id.

## Maintenance review

The protocol compatibility section says how the Host admits a structural patch, how moves in one patch are ordered, and that only the owner's archive drops a thread's saved entry today (`archived-thread-entry-kept`). The inventory, README overview and onboarding are unchanged.
