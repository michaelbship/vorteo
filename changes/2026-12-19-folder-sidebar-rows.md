### Features

- Add the folder sidebar's row model: the tree of folders and threads that is drawn, each folder's rolled-up state and thread count, and the rule for which rows show where work happens. Pure functions over the sidebar's stored tree and the threads; nothing draws them yet.
- The header path, the reveal and the move destinations follow what the list draws: a thread restored by hand from an archived folder shows at the top everywhere, an archived folder is never opened or offered as a destination, and a cached folder stored under the wrong key does not stop the list.
- A very deep chain of folders, or of subagents under one another, does not stop the model: the tree, the flat list, the roll-up and the icon rule are built without recursion. A thread whose place is not known yet does not cost its folder the place icon, and a pinned subagent comes first among the subagents of one starter.

## Maintenance review

Extended the "Folder sidebar" inventory entry. One test file covers stored-data risks: many threads on two daemons each drawn once, a label for a removed folder, a Space with no folder, forward and folder loops, and a folder whose threads are all archived. Five cases added in review were shown failing first: a thread restored from an archived folder, an archived folder as a destination, a mismatched cached folder, a call-stack overflow at depth 6,000, and the lost icon. Filing uses the protocol's rule and id functions; no second rule exists. The roll-up applies the handed-in rule level by level, as its comment states. No stored data or wire shape changes. README overview and onboarding are unchanged.
