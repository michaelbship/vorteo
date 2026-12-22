### Improvements

- A dragged thread now lands exactly where the line showed when you drop it just below another thread you placed. The threads you placed also stay where they are when you make, move or remove a folder beside them.
- Dropping a thread on the row of the folder it is already in lets it sort again.

## Maintenance review

Follows the rule that a dragged thread keeps its spot; the drag and drop entry of the inventory and the protocol compatibility page describe the additions. No new wire fields. Known limit: when you remove a folder that held two or more threads that sort, a sorting thread that stood above another subfolder can end up below it. Dragging it back places it. Fixing that needs the Host to move the entries together with the removal. Tidy removes folders without saving spots, so a placed thread below a tidied folder can move by a row when other threads leave later. README unaffected: it does not describe sorting inside folders.
