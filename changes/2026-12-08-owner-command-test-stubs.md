### Fixes

- Three WebSocket server test suites (browser tools, relay reconnect, terminal notifications) pass again. Their agent manager stand-ins lacked `setOwnerCommandRecords`, which the server has called since owner commands landed, so all 48 of their tests failed at construction. The relay suite's session stand-in also lacked `ownerCommandRefusal`, which the server calls when it builds server info for a password sign-in, so three password tests got no server info.

## Maintenance review

Tests only. Each suite builds its own agent manager stand-in, so each gets the method; the relay suite's session stand-in mirrors the real rule (owner, password, direct connection); the notifications suite already had it, and no other stand-in constructs the WebSocket server. No inventory change. README unchanged.
