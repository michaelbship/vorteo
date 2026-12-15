### Fixes

- The installer fetches a release for an existing installation from the release repository by address, not from the source checkout's `origin`. An installation adopted from an older deployment can have an origin without release tags, where the upgrade stopped with "couldn't find remote ref".

## Maintenance review

- Scope is one `git fetch` in `install.sh` and one assertion added to the existing upgrade case in `scripts/installer/install-sh.test.mjs`. A fresh install already cloned by address.
