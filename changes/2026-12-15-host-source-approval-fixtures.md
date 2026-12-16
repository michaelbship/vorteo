### Fixes

- Corrected the Host source approval tests so they check both build and installation against the exact upload the owner approved.

## Maintenance review

- Reproduced the failure on main. The test fixture now simulates both Host preparation and installation. The production approval, startup validation and installation paths are unchanged.
