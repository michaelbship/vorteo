### Fixes

- If the app saved its agent directory while a newer agent read completed, the cache could store the newer resume point next to the older agent rows, so a reload within the next second, or after a failed save, kept showing a renamed, archived or answered agent as it was. Each save now stores the resume point that matches the rows it writes.
- When the local cache was over its size budget, a page reload evicted chat histories in alphabetical order instead of least recently active first, and a chat being reopened could be evicted by the very write its reopening flushed. Chat histories are now evicted by when their newest message happened, the same before and after a reload, and chats being read or shown are evicted last.

## Maintenance review

Client-only fix to the replica cache's saved agent cursor and its eviction, with no protocol or daemon change. Stored chat histories keep the format older builds read. The feature inventory, README overview and onboarding are unchanged.
