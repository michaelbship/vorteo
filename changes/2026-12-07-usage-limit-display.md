### Improvements

- A thread stopped at its account's usage limit now shows the limit in one place: a card above the message box that names the account, shows when the thread resumes and holds Switch account, Resume now and Don't resume. The queue header says Held.
- The conversation keeps one plain line per run of stops, such as "Usage limit reached 4 times · 1:30 AM to 6:05 AM", instead of a yellow notice with its own Switch account button for every failed attempt. The resume messages inside a run fold into that line, which opens to show them; find, the outline and the Full display still reach them. Stops within the same minute show that minute once.

## Maintenance review

Revised the automatic-resume and quota-stop entries in the customizations inventory, the quota guide and the README's usage-limit item to describe the single card, the Held queue status and the conversation line. Interface only; no protocol or daemon change. The two "Switch account" translation strings used only by the old conversation notice are removed.
