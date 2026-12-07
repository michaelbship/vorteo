### Fixes

- The history lookup tool has a timeline label ("Read earlier history"), as every advertised tool must.
- The WebSocket notification tests stub the owner command ledger the server now hands to the agent manager. Test only.

## Maintenance review

No inventory change. Both gaps appear only with newer main: its tool catalog test requires a label for each advertised tool, and its notification tests build the server with an explicit stub that the owner command change's constructor call was missing from. README overview and onboarding are unchanged.
