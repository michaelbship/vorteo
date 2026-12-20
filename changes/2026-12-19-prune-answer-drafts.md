### Fixes

- Unsent answer photos are deleted once their question is rewritten, answered elsewhere, withdrawn or archived, instead of staying on the device until the app reloads.

## Maintenance review

Open questions drafts now follow each host's thread list: when a thread's record changes, drafts of questions it no longer holds open are dropped and their photos released and deleted. A thread whose record is missing, still loading or on a disconnected host, keeps its drafts. A photo pick that finishes after the draft's question changed deletes its photos, and each picked photo is held from the moment it is saved. Draft functions name their argument `draftKey`. The draft regression uses the existing attachment store test adapter and verifies that the storage service deletes both photos. It fails with pruning disabled. The feature inventory describes when obsolete drafts are removed.
