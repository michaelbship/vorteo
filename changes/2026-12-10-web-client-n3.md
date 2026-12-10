### Fixes

- The web client left a replaced connection open when it reconnected, because browsers reject the close code it used, so the server kept sending the whole stream to both sockets for about 45 seconds. The client now closes the old socket with a normal closure when the code is rejected.
- Returning to a busy tab no longer forces a reconnect and full resync: a foreground connection check whose reply is late is treated as inconclusive when other frames arrived on the same connection in the meantime. A connection that delivers nothing is still replaced after 3 seconds.

## Maintenance review

Client library only (WebSocket transport close and the foreground connection check), with no wire, timeout or server change; the feature inventory, README overview and onboarding are unchanged.
