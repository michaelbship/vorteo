### Features

- The profile editor has a **Node access** row: **None (Chat only)**, or **Selected Nodes** with Home and each linked Node, its status and access, and a primary star. It uses the Nodes listed in Settings and saves the profile's optional `nodeAccess`.
- On a Host that does not apply profile Node access, the row is read-only, and the app refuses to start or hand off a thread on a restricted profile, or to switch a thread onto one, instead of launching it without the restriction. A plain profile still works.
- The same check runs before a thread continues with recorded context, and again before the app replays a creation the Host did not record during a disconnect. Verified plain profiles can still be retried on older Hosts.

## Maintenance review

- The app uses `ProfileNodeAccessField` with a model and a Node list hook. The draft submit, profile switch, handoffs, and reconnect replay use the launch guard. The app and client share the profile lookup and Node policy check.
- Tests with a fake Host configuration cover a plain launch and refusals for restricted, stale, aliased or unreadable profiles on older Hosts. The form test keeps Node access together with environment exclusions.
- The inventory's Node access entry now says the app refuses a restricted profile on a Host without Node access support, instead of launching it unrestricted.
- Client transport tests cover replay with plain and restricted profiles on an older Host.
- The client loads the profile lookup only when it must check a replay against an older Host without the app's verifier, so its startup graph stays free of the profile schemas (the existing check that the client loads without Zod).
- Test names describe the behaviour they check.
