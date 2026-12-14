### Fixes

- The fresh full installation test explicitly requests a Dev container so it can verify both Host and Dev readiness.

## Maintenance review

Command-level tests run a recording fixture for both historical tags in full and Host-only scenarios.

The wrap test still exercises automatic discovery of the legacy deployment. The two historical installer tags accept explicit opt-in and default to Dev, so their upgrade fixtures retain the original arguments. This test harness change does not affect the installer or the customizations inventory.
