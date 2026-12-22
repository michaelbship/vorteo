### Features

- The Host side of the folder sidebar. Before the first set-up of the folder sidebar is written, the Host keeps a dated copy of the sidebar file. Only the owner's app, signed in as the owner, on the socket that sent the request, runs the set-up, marks it run, archives a folder or files a thread directly; no client writes a removed folder's forward. A new thread can ask to reuse the live record of its directory instead of making another (`reuseDirectoryRecord`). One Host configuration line, `daemon.threadFolders: false`, stops the Host advertising `threadFolders`, which brings the earlier sidebar back for that installation with its data unchanged.
- A thread put at the top level keeps that choice: an empty `folderId` on `create_agent` records it, and a subagent of a thread at the top level starts there too. A subagent takes the folder its starter was last saved in.
- `create_agent` refuses a `folderId` for a thread on another daemon with a plain message.
- Sidebar order lists the Host builds are bounded before saving, the repaired state is checked as a reader checks it, and a stored file with one list over the limit is read instead of refused, so no edit can leave the sidebar unreadable. A set-up sent again writes nothing.

## Maintenance review

Revised the "Folders that hold threads" inventory entry: the Host now guards and backs up the tree's writes, thread entries live only in the tree's own order, and the limits (no filing across daemons, forwards never pruned) carry KNOWN-LIMITATION tags. The owner check reads the client kind of the socket that sent the request (PR A), with a row in the resumed-socket table. The protocol compatibility section documents the configuration line, the order bound and the owner-only keys. No interface draws the tree yet. README overview and onboarding are unchanged.
