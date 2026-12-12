### Maintenance

- In unreleased changes, the replica cache ranked a stored chat history by the last timestamp its text search found, which a dated record inside a tool call's output or a plugin card could supply, and evicted a chat opened from long ago in the very write that cached it. It now ranks each chat by its own newest message and evicts chats a window holds open last.

## Maintenance review

Client-only change to the replica cache's timeline eviction, correcting the two unreleased cache-eviction fragments to match; no protocol, daemon or stored format change. The feature inventory, README overview and onboarding are unchanged.
