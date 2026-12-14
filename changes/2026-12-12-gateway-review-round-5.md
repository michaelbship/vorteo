### Fixes

- When only one spelling of the proxy exclusion list is set, for the account or the daemon, the other spelling now starts from its exclusions before a plain-http gateway's host is added, so a client that reads either spelling keeps every exclusion. Explicit values of both spellings are kept as they are.

## Maintenance review

Closes the `NO_PROXY` and `no_proxy` spelling cases of rounds 4 and 5 in one rule. The rule is written as a table above `gatewayNoProxy` in `gateway-auth.ts`, and the launch capture test encodes it as one row per combination, each checking both pinned values, including the upper-case-only case both reviewers reproduced and an IPv6 row. The five rows with only one spelling set failed before the change. The providers guide states the rule; the README is unchanged.
