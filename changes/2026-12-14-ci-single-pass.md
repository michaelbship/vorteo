### Maintenance

- Test each change once. Remove the merge queue so a pull request merges when its required checks pass on an up-to-date branch. A merge to `main` reruns only the required checks. The Ubuntu server tests join the heavy suites, which run nightly, on manual runs and on release tags. The Nix and Container workflows run nightly and on demand.
- The guarded publisher refuses a pull request that is behind `main` when there is no merge queue, and says to merge `main` into the branch.
- Known limitation: a regression in a heavy suite surfaces in the next nightly run, not before the merge.

## Maintenance review

CI routing and repository rules only; product behavior is unchanged. `docs/testing.md`, `docs/release.md` and `docs/task-delivery.md` describe the single pass, the missing merge queue and the up-to-date requirement. README overview and onboarding are unchanged.
