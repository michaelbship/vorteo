### Maintenance

- Factory's issue claims now run on a lock that the graph engine shares. Their refs, bytes and rules are unchanged, and a check pins them to what the earlier code wrote.
- The lock can also hold a named one-at-a-time job, such as merge or release, for one run on one Host. No run uses it yet.

## Maintenance review

The Graph engine, first step entry now says the locks between machines are built and unused. Take, renew, release and takeover moved out of Factory's claim code into the graph engine's `locks` folder, and Factory keeps the parts that are specific to issues. No wire message, setting, capability or app change. The guide's Locks section now separates what exists from what is planned, and the ideas list gained four entries. README is unchanged because nothing a user can see changed.
