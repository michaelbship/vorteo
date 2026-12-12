### Features

- The daemon reports what its account-order move rule sees for each row (`usage.account_order.status`, behind the `accountOrderStatus` feature): whether the mover acts on that kind of account at all (only direct Claude full sign-ins today), whether a thread could move there now and why not (model, 1% rule, a reset within 15 minutes, readiness, a paid or unmeasured route), the limiting window's remaining percent and reset, loaded ordinary threads per account, and threads held off an account until its reset. It names the current and next account. Rows are judged with the mover's own facts and checks, for one model: the one most loaded Claude threads use, or the host's default.

## Maintenance review

The owner-send row reader is now `readOrderRows`, shared by the mover and the status read; the mover's behaviour is unchanged. README unchanged.
