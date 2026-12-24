### Fixes

- Changing the Nodes of a thread whose owner never chose about sharing no longer stores the Host's sharing default as the owner's choice.

## Maintenance review

Scope: the Node menu of a running thread (`account-preset-menu.tsx`). A Node change on a thread without a stored choice is sent without `nodePolicy` until the owner moves a sharing switch, so the thread keeps following its Host. A Host that does not advertise `workerNodeSharingDefault` keeps the earlier behavior. Result: page only, no protocol change. README is unchanged because the overview does not describe this switch.
