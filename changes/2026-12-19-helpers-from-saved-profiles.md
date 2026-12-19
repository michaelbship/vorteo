### Changed

- An agent can start a helper from a saved profile without naming a provider. The helper follows the profile's models and the owner's account order, like any new thread.
- An agent that names neither a profile nor a provider gets the owner's default profile, but only when that gives the helper no more access than the agent has. Otherwise, or with no default set, the launch is refused with the reason. A supervisor with one configured worker is told to launch that worker.
- The `create_agent` tool text and the built-in skills now say to pass `profileId` and leave `provider` out.

## Maintenance review

- Scope: `create-agent/create.ts` (routed and default helper launches, the access check), `tools/paseo-tools.ts` (an agent-scoped call may omit `provider`; descriptions), `bootstrap.ts` (the agent tools get the route facts reader), skills text. No wire or stored-data change.
- Security: the default profile is read once with the launch's admitted settings, and the check runs after the workspace is resolved, with the access ceiling's comparator and its truthful assertions; account ids are judged by provider type. The default-profile cases are in `profile-route-launch.test.ts`. An explicitly named profile is not checked against the caller, as before (the launch ceiling only reports).
- Not ported here: routing a schedule's saved profile (it needs usage-limit checks that are not part of this change). Inventory entry added. README overview and onboarding are unchanged.
- The default-profile check names both threads by provider type with the access ceiling's own mapping, which also stops on a loop in an account's ancestry.
- `withProviderType` (access-ceiling/admit.ts) names an account by its provider type for the default-profile check; the profile-update ceiling uses it too.
- Tests: a helper naming a profile with a provider of another family is refused, for a library profile by the resolver and for a daemon-local profile by the pinned launch's own check.
- Tests: the agent-scoped `create_agent` schema accepts a call naming neither profile nor provider, and still refuses a bare provider with no model.
