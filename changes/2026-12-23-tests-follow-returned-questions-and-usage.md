### Improvements

- Tests follow the returned plugin settings search and the return time of a used-up account.

## Maintenance review

Scope: tests only. The settings search test gives its sample plugin the lists the sidebar reads, and the Quotas list test expects the short label of a used-up account to say until when. A comment names the row that has the Next button. Existing cases cover both, no behavior changes, and no inventory entry is affected.
