# Plans, handoffs, and installation delivery

Read this reference when preparing formal implementation plans, carrying approved plans into new threads, or delivering Lab/Host and Worker installation changes.

## Delivering installation changes

For an authorized interface change on a Lab installation, the Host thread claims the affected files and edits the served live checkout, or promotes its prepared local branch. Verify Fast Refresh and the requested behavior. Coordinate file overlaps and snapshot locks with their owners. Builds handles GitHub integration separately. See `docs/live-dev-mode.md` in the Vorteo repository.

For Host (and any legacy Dev, if still installed) runtime updates, read the installed `installation-maintenance` skill and inspect its client's `capabilities` before proposing a host handoff. Prepare and validate committed source, submit an update for each affected target, and return its exact owner approval link. Follow contribution receipts through installation and verify the result. The scoped client requests operations; it cannot approve them. A missing capability or concrete policy rejection requires bootstrap or repair, not broader guest credentials. Include delivery, approval and installed-behavior verification as separate checklist items when planning this work.

## Formal plans and handoff checklists

Follow the thread's system-prompt rules for `get_checklist`, `update_checklist`, `get_journal`, and `append_journal` (concise plain-language text, machine details in `metadata`/`machineContext`, no secrets, and live status transitions).

- When asked to "build a plan", "prepare a plan", or "draft a plan", produce a reviewable plan with concrete checklist items naming each deliverable and how to verify it, plus dependencies, unresolved decisions, constraints, and validation/delivery steps proportional to the work. Planning alone does not authorize implementation.
- Once implementation is authorized, initialize the thread's checklist from the accepted items. For a new thread, pass the accepted plan, checklist, decisions, constraints, and existing authorization in `create_agent.initialPrompt`. A handoff carries completed, pending, and blocked work with its evidence; it does not restart the checklist or re-request authorization already given.
- Read `get_checklist` before creating items; use `get_checklist` with `id` to inspect details and dependents. `owner` records an assignment without launching an agent. Native provider tasks remain visible and must be edited with their native tool rather than duplicated in Vorteo. If checklist tools are unavailable, keep the plan in text and state that the native checklist could not be updated.
- Update existing items instead of appending duplicates. Worker completion alone does not complete its parent's integration or acceptance item, and checklist updates never grant permission to delegate, publish, deploy, or restart services.
