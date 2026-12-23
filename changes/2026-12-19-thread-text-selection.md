### Interface

- Thread text can be selected across paragraphs, Markdown blocks, messages and expanded tool output in the browser, and copied as clean text without controls or times. The thread keeps selected rows mounted while it scrolls, extends the highlight while the pointer stays past the edge, and ends a drag released outside the thread.
- Phone builds with the new native text layout module add selection handles that span rows, including visible Markdown, code and table cells. On Android, copying code skips line numbers and language labels. Older builds keep selection inside one text view.

## Maintenance review

Scope: the selection window and both stream strategies, the selection copy surface (web content, native range and surface, selection body), message, tool call, diff and highlighted content views, the mobile panel edge-pan reservation, a native `PaseoTextLayout` module for iOS and Android, the Markdown renderer patch, two strings in nine languages, and the native text selection, Markdown renderer and mobile panel guides. Focused tests cover the selection window, web virtualization, the web strategy and selection copy. Added the "Thread text selection" inventory entry. Native handles were not checked here: they need new app builds and a phone.
