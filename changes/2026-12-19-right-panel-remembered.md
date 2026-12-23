### Interface

- The right-hand panel keeps the width you drag it to and its open or collapsed state across every workspace, thread switch and reload, instead of resetting per workspace.

## Maintenance review

Scope: the panel store (schema version 20 to 21, two new optional persisted fields, existing migrations kept), the desktop split container, the explorer frame, the native explorer dock and the workspace screen. A width an older version saved per workspace stays as the fallback until the panel is resized once; nothing stored is deleted. Unit cases cover the upgrade defaults, clamping and the fallback order. Updated the "Floating navigation and supporting cards" inventory entry.
