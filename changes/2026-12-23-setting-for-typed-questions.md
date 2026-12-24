### Improvements

- Settings, Host & Updates has a new switch in its Threads card, **Find questions typed in a reply**. It is on by default: a question an agent asks only in its reply is added to your open questions. Switch it off to save the short model call this takes.

## Maintenance review

Nothing could store a choice about this check. `questionExtraction` can now be patched in the live config, and the daemon keeps the choice in `question-extraction.json` beside `config.json`, as `usage-rollover.json` does, because an older daemon does not start with an unknown key in `config.json`. A missing or unreadable file means on. Clients show the switch only when the daemon reports the key, so older daemons and older clients behave as before. The compatibility note and the inventory entry are updated. README unaffected: it does not describe this check.
