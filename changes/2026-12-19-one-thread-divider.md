### Fixes

- Desktop chat shows one draggable divider beside the open right panel, including on hover. Close the panel to resize the conversation and composer together.

## Maintenance review

Scope: `columns/layout.tsx` shows the text column's resize handle only when the cards sit inline, and `view.tsx` passes that fact. Updated the "Resizable conversation and card regions" inventory entry and the browser case in `scrolling-agent-cards.spec.ts`. Stored widths and phone layout are unchanged. The browser case was not run here.
