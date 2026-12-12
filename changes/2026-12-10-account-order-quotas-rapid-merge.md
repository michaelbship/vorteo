### Maintenance

- Brought the Quotas account-order card and the daemon's account-order status read onto Rapid's live code.

## Maintenance review

Merge of the Mac `feat/account-order-quotas-ui` work (a7ef1d49a) into `feat/account-order-rapid`. The inventory keeps the move rule's current entry and adds the Quotas line; the Quotas list keeps Rapid's runway imports and adds the account-order hook. Status-read and account-order server tests 27 of 27, Quotas unit tests 7 of 7, and the Quotas browser tests 16 of 16 in Chromium.
