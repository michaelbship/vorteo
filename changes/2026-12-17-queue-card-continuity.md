### Fixes

- Keep the queue and its controls visible while a message opens for editing. The count includes locally saved messages waiting to sync.
- Save Open questions answers immediately and deliver them in queue order. Answers wait for the current turn to finish and respect Pause unless you choose Send now.

## Maintenance review

The editor loads inside its row. The queue combines Host messages, local changes and recovered drafts by message ID. Answers use ordinary owner message delivery with stable IDs, and agent tools withhold the answer content until acceptance. Permission approvals and explicit Send now remain available.
