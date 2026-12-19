### Features

- The owner can connect a private Git repository of skills through the daemon API. This is server groundwork: no app screen or CLI command calls it yet. A sync installs its valid skill folders with the Host's signed-in `gh`, `glab`, `tea` or `git`, storing no token, and a proposed change goes to a new pull-request branch only. Connecting and proposing need a direct, password-authenticated owner app session.

- If a previously synced skill folder still exists but its manifest is missing or unreadable, sync reports it as skipped and keeps the installed copy, its account links and its last good revision.

### Fixes

- A skills folder that is a symbolic link, a file or resolves outside the clone refuses the sync and the proposal before anything is touched.
- A skill that synced before and now arrives broken keeps its last good copy and link; only a skill that is gone from the repository is removed.
- A repository URL whose host is not a plain name and port is refused, as the short git@host form already was.

## Maintenance review

- Protocol: `agent.skills.repo.*` messages gated on `privateSkillsRepo` (`daemon.read` for status, `daemon.manage` otherwise; not agent tools), documented under protocol compatibility with its removal date.
- Security: owner gate in `session.ts` (the predicate that guards Node changes), folder guard in `private-repo.ts`, and a test that a broken skill keeps its last good copy (failed without the fix). A sync trusts the repository's whole base branch; `docs/skill-library.md` says so. Real `gh`, `glab` and `tea` runs are not verified here.
- This commit can be left out on its own: nothing later depends on it. Inventory entry added. README overview and onboarding are unchanged.
