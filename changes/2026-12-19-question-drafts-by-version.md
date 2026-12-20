### Fixes

- A rewritten question opens a fresh answer box. Draft text and photos stay with the original question version and thread.
- Words and photos in an open Other box are included with a multi-select answer.
- A subagent whose question is under parent review stays out of Clear finished and the owner's inbox.

## Maintenance review

The app keys drafts by host, thread, ask time, question ID and the same wording fingerprint checked by the daemon. Answer controls collect open-box content once for every answer type. Question model and draft tests cover the changes, and the subagent test verifies that summary snapshots retain the recorded wait. Gallery layout coverage uses the layout functions directly. The feature inventory records the draft boundary.
