### Improvements

- Confirmation dialogs open with their confirming action focused, so Enter confirms without the mouse. A dialog with a field to type or choose in keeps its previous first focus, and Cancel, the close button and unavailable actions are never the default.

## Maintenance review

- Scope is the web overlay's opening focus and two DOM markers on the shared action footer. Native sheets and system alerts are unchanged.
- The default action is the last enabled action of a dialog's footer outside its leading group. Enter now confirms destructive dialogs too, which the owner asked for; Escape still cancels.
