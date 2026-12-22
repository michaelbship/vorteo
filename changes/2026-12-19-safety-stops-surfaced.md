### Interface

- A supervised worker in bypass mode that a safety check stops reaches All open questions at once, and the thread that started it, its workspace and project show Needs input.
- Approval cards show a safety check's reason in a warning callout and a `Deletes:` finding in a danger callout.
- On a phone, a "Stopped by safety check" bar jumps to the approval, and the closed sidebar menu button shows a dot while a safety stop waits.

## Maintenance review

Scope: `isBypassSafetyStop` and `extractSafetyDetails` in the Open questions model (a safety stop skips the owner-escalation delay; an approval that matched an ask rule is not a safety stop; reasons are sanitized), the thread and workspace roll-up (`workspace-agent-activity.ts`, `workspace-status`), the callouts in `approval-item.tsx`, the jump bar in `agent-stream/view.tsx` and the menu dot in `sidebar-menu-toggle.tsx`. Labels are unchanged ("Open questions", "Open thread"). Tests: safety-stop classification and sanitizing, owner-visible stops, and the workspace roll-up. Not an access change: a safety stop is shown sooner, never answered for the owner. Added the "Safety stops surfaced" inventory entry.
