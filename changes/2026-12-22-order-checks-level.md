### Fixes

- An automatic move passes over an account that lacks the thread's thinking level and tries the next one. Before, it chose that account, the switch was refused, and the thread stayed where it was without a reason. This also applies to a new thread refused at its usage limit, and to the move to a profile's next model. When no account is left, the Waiting line says which model and level are missing.

## Maintenance review

`takesModel` in `account-order/owner-send.ts` is the one answer to whether an account takes a thread's model at its level, for the account order, a refused launch and the next-model check. The thread's own account is not asked for the level, because staying needs no switch. The switch check itself is unchanged and still refuses a level that neither account lists. Extended the switch test (the next account takes the thread), the refused-launch tests and the end-of-order test (the Waiting line). Inventory: "Account order selection" updated. README unchanged: it does not describe thinking levels in the account order.
