### Fixes

- Keep a workspace mounted while a file or plugin tab from another group member holds unsaved changes.

## Maintenance review

The pane carries the workspace that owns the layout alongside the tab's execution environment. Modified tabs use the layout identity for retention and close checks. Files and plugin calls still use their own execution environment. The workspace retention policy and inventory describe the group-tab behavior.
