### Fixes

- `get_account_usage` keeps an account's last known usage numbers when a usage check is throttled or the reading is old, marked `stale` with its age, instead of returning no numbers. An account with room overall but one model used up now reports the reason `model_cap`.

## Maintenance review

`summarizeAccountUsage` dropped the whole reading when it was older than five minutes or carried the usage reader's rate-limited note, so `weekly`, `weeklyHeadroomPct` and `modelCaps` were empty while the daemon held the numbers. It now reads those windows and adds `stale: true` to the account and pool rows. `status` stays `unknown` with the reason `stale` or `rate_limited`, so a caller that requires a current reading behaves as before; a window that the old reading shows used up, with its reset still ahead, reports `out` or `waiting` as a fresh one would. A window whose reset has passed is still dropped. On an account row whose `status` is `ok`, `reason` is `model_cap` when `modelCaps` lists a used-up model; it was `null`.

Tool output only: no wire schema, client or tool description changes. The worker picker and spread are unchanged and still need a reading under five minutes old for headroom numbers; without one the spread orders accounts by fewest placed workers, so it does not pile onto one account. After a daemon restart the Claude usage reader has no last good reading until its first successful check, so a throttled account reports `unavailable` until then. Two existing usage summary cases were updated and one throttled case added. README is unchanged.
