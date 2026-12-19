### Maintenance

- Give the server test fixtures the question notification hook and the per-socket gates the server now asks for.

## Maintenance review

Question notifications: the server registers a question hook on its agent manager at construction and asks each session whether its socket may manage browser push, and five server suites still used fixtures from before both existed. On the previous commit the notifications suite failed while building its server, and the terminal notifications (10 cases), relay reconnect (34), browser tools (4) and account creation (1) suites failed the same way. The fixtures now carry the hook and closed gates, including the execution node gate the account creation and notifications fixtures also lacked. All five suites pass: 10, 10, 34, 4 and 4 cases. Test files only; installed behavior, the inventory and the README are unchanged. Not installed.
