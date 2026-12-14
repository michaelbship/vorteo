### Fixes

- Preserve the main branch’s recovery and worker archive behavior when integrating provider switches and model-family limits.

## Maintenance review

Reviewed the incoming main changes through #1010 against provider state, quota admission and account switching. Main contains the account-switching foundation from #815, #832, #833 and #835. This branch retains the switch-dialog guidance and interrupted-switch recovery. The inventory keeps main's Codex writer-lock recovery and finished-worker archive rules alongside the branch's provider switches and model-family limits.
