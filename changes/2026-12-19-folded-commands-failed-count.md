### Interface

- When a thread folds finished work into one line, the line says how many commands failed, as in "Ran 4 commands (1 failed)", so a failure shows without opening the group. Every supported language has the wording.

## Maintenance review

Scope: the overview summary counts failed shell commands, the folded label joins the count through one translatable string (full-width parentheses in Japanese and Chinese), and the Korean edited-files and ran-commands strings lose a trailing full stop that showed between joined parts. The projection test covers the count. Added the "Failed commands on the folded line" inventory entry.
