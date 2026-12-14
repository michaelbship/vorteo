### Fixes

- A plain-http gateway's host joins `NO_PROXY` and `no_proxy` at launch each after the entries already in force for that variable, the account's own setting or else the daemon's, so neither loses its exclusions. An IPv6 host goes in both its bracketed and bare forms.

### Maintenance

- The real Claude Code gateway test and the change notes describe what it checks: no connections to its recording proxy, and that it runs by hand rather than in a release gate.

## Maintenance review

Fixes from the fourth ordinary review and the independent security review's second-pass nits. The launch capture test now covers differing upper- and lower-case daemon values with an account override, and an IPv6 gateway; both rows failed before the change. The round 3 change note is corrected in place (unreleased): the real-program test runs by hand, and the proxy exclusion holds for launches. The providers guide describes the exclusion; the README is unchanged.
