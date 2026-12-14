### Maintenance

- Merge main into Codex thread recovery and keep the daemon client's owner-command calls beside main's shared files and workspace suggestions.

## Maintenance review

The only conflict was one import line in the daemon client; it now imports both sides' names. Main's shared files and workspace suggestion entries arrive with their own inventory updates; the Codex recovery and owner-command entries are unchanged.
