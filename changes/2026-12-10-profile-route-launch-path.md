### Fixes

- A new thread the owner starts from the app (create_agent_request, or agent.create.request from an owner app client) now really follows its profile: until now only Factory launches reached the profile routing, and the owner's own threads ran on the composer's account as before.
- Factory launches, MCP, schedules, lead launches, re-creates, profile switches, a request from an agent (for example a subagent creating a worker) and a command-line client's request are never routed: they keep the account they name.
- The owner's account order always decides, whatever "Move in order" says; that switch governs only automatic moves of running threads.
- Which accounts a profile launch may use, per model, in order: a known stop or a used-up plan is skipped; room is used; an account with no reading, a stale one or no readings at all is used after one short fresh read (as every launch does today, so the first launch after a restart doesn't wait); a subscription with extra usage on is used while its plan has room and only when the owner picked it once the plan is out; a model gateway only when the profile names it or the owner picked it, or when no subscription on this Host offers the model; Codex follows today's direct-launch rule.
- A hold names the account the owner picked, says when accounts were skipped only because they would cost money and how to use one ("pick Work yourself to use its extra usage"), and gives the reset time in the owner's time zone, or says "UTC" when none is set.
- A profile that crosses provider type (Claude, then Codex) launches with the chosen model's provider, model, permissions and speed, and its launch record says so; the profile-wide instructions stay.

### Known limitations

- profile-route-unknown-usage-eligible: an account with no usable reading is eligible after one bounded fresh read, like every launch today. To close: keep every provider's reading fresh, then skip unknown accounts while a measured one has room.
- profile-route-nearly-out-last-resort: a subscription with extra usage off at or below 1% left runs only when nothing else can (it cannot cost money). A metered one that low needs the owner's pick or the profile naming it, like one that is out. To close: a per-profile owner choice to wait instead.
- profile-claude-api-key-metered: an API-key Claude sign-in can't be told apart from a subscription with extra usage on, so both are treated as metered.
- profile-route-launch-record-workflow: when a launch crosses provider type, its launch record keeps the workflow id and configuration revision of the per-provider workflow it was resolved from (the first entry's type), so project policy still matches the profile by that workflow. To close: resolve every launch through the profile list.
- profile-route-cli-unrouted: the command-line client names its account explicitly, so its requests are not routed.

### Test notes

- Every claim is now tested where a real launch enters: a session-level create_agent_request with a real Session and AgentManager (owner app routed; CLI and an agent's worker request not routed), createAgentCommand with a Factory-shaped input (not routed), moves off with an order unlike the provider list, a table with a row per account rule, the cross-provider launch through the session, and the hold texts. Each failed on 8cba7b708 first.

## Maintenance review

Routing now needs the session's explicit opt-in (routeProfile, set only for owner app requests without a calling agent); having the facts reader no longer routes anything. The per-account rule lives in one function (accountVerdict) with one test table. The fresh read is the usage service's shared listUsage raced against a 3-second timer, only when the cache is empty or stale.
