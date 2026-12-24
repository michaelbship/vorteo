### Fixes

- A profile with no worker links no longer refuses to start workers. An empty list of links now means the same as none: each thread chooses the best profile or model for every worker itself. Threads already running on such a profile pick this up after the update, without re-applying the profile.

### Improvements

- Worker links are optional. A profile with links still starts workers only on those profiles; a profile without links lets its threads start a worker on any saved profile, or on a provider and model they name. Agents are told this where they launch workers.
- Turning delegation off is now its own profile setting. Removing a profile's last worker link can no longer switch delegation off by accident.

## Maintenance review

Made worker links optional on the daemon. `profileWorkerLinks` and `linkedWorkers` read an empty `workerProfileIds` list, saved or frozen on a thread, as no links, so `resolveProfileWorkers`, the preset fence, `resolveMcpProfileInput` and profile updates treat it like an absent list. Delegation off moved to the optional profile field `delegation: "off"`, read by `delegationDisabled`, the fence, `create_agent` and `request_lead_launch`; `withoutStaleDelegationOff` drops the frozen "Delegation is disabled" sentence from threads launched under the old rule. `COMPAT(workerFreeChoice)` advertises the rule so the app can offer the switch only on daemons that read it. Worker links, the single older worker slot, managed-worker limits, the default-profile access check, account binding, node, quota and budget limits are unchanged. Profiles that used an empty list to switch delegation off now choose freely until the owner turns delegation off. README is unchanged because its overview does not describe worker links.
