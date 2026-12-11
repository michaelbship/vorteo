### Fixes

- If the app saved its agent directory while a newer agent read completed, the cache could store the newer resume point next to the older agent rows, so a reload within the next second, or after a failed save, kept showing a renamed, archived or answered agent as it was. Each save now stores the resume point that matches the rows it writes.
- When the local cache was over its size budget, a page reload evicted chat histories in alphabetical order instead of oldest first, a chat being reopened could be evicted by the very write its reopening flushed, and a chat history deleted by another tab's eviction stayed missing because this tab thought it was already stored. Each stored chat history now records when it was saved, a chat being read is evicted last, and an unchanged history is written again when the store no longer holds it.

## Maintenance review

Client-only fix to the replica cache's saved agent cursor and its eviction, with no protocol or daemon change. Stored chat histories gain a save time, so an older app build still open in another tab discards them and loads those chats from the daemon once. The feature inventory, README overview and onboarding are unchanged.
