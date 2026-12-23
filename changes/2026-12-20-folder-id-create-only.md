### Changes

- Agents name a folder only when they create a thread. `update_agent` no longer takes `folderId`, and `create_agent`'s `folderId` has no description, so the agent tool catalog stays within its size limit. The owner's app still moves any thread.

## Maintenance review

The agent tool catalog measured 14,591 tokens with both folder arguments and 14,508 with both bare, against a limit of 14,500; one bare argument fits. Removed the update path's check and its F6 to F8 rows and tests; the F9 rows now run on `create_agent`. Updated the "Folders that hold threads" inventory entry and the protocol compatibility section. README overview and onboarding are unchanged.
