### Fixes

- After an account switch that carried a Claude conversation, a turn that fails before the carry is confirmed is still handled by the switch's own offer to continue with recorded context; the lost-conversation check waits until the carry is confirmed.

## Maintenance review

Combined-branch merge of "A Claude thread whose saved conversation is gone" with the carried-session switch. The check is skipped only while the latest switch's carry is unconfirmed; a confirmed carry and a profile change on one account are checked as usual. The start-new-session switch never carries a lost conversation, and a refused turn start gives back the owner-command delivery it held. A switch test covers an unconfirmed carry, a same-account profile change and a declined carry.
