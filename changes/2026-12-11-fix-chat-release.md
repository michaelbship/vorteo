### Fixes

- Releasing an unused chat could lose the attachment chips of messages sent from this window or delivered from the queue, overwrite a cached chat's saved position so reopening it lost "load older", keep its task checklist in memory, and miss a chat that was still mounted after several quick tab switches. Such chats are now kept or stored unchanged, few chats streaming large output are still reviewed, and the record of released chats stays bounded.
- A history page requested before a chat was released could arrive after the reopened chat had caught up and move it back to older messages. Pages requested before a chat's latest release are now ignored.

## Maintenance review

Client-only fix to chat timeline retention in the viewed-timeline sync, its retention rules, the session store's release of a chat and the host runtime's timeline fetch, with no protocol or daemon change; the feature inventory, README overview and onboarding are unchanged.
