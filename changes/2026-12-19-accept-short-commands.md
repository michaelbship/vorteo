### Interface

- In All open questions, a short, clean tool command (at most 4 lines and 220 characters, not blank, with no hidden or control characters, and nothing else in the request) is shown in full at once with Accept ready. Longer or escaped commands still have to be expanded and read to the end before Accept appears.

## Maintenance review

Relaxes the existing "seen to the end" rule for short, clean commands only; offered as its own commit so it can be dropped. Scope: `classifyApprovalCommand` in the Open questions model and the command block in `approval-item.tsx`. A case table over the classifier covers lengths, escapes (carriage return, `\r\n`, bidirectional override, zero-width space), the 200-line limit and non-tool requests, tabs or unusual spaces that can stop a line from wrapping, blank commands, and requests whose input holds more than the command (only the command is shown, so the rest would be accepted unseen); the card passes the request's input to the classifier for that check. Labels and buttons are unchanged. The inventory entry is unchanged: the "Safety stops surfaced" and Open questions entries do not describe the Accept rule.
