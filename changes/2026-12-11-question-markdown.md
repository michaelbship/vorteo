### Improvements

- An Open question's explanation is now Markdown, in the Open questions card and in the Factory owner panel: paragraphs, bullets with indented sub-bullets, numbered steps, **bold**, _italics_, `code` and links, at the card's compact muted size. Web addresses and forge references such as #123 still open as before. A single unstructured paragraph, as most older questions are, keeps its earlier layout, split at sentence breaks.
- A line break in an option description or a recommended default shows as one; a written answer whose default has a line break opens as a multi-line field.
- Agents are told to write the explanation as Markdown (short paragraphs, bullets with sub-bullets, numbered steps, bold for the key point) and to keep the question to one plain line and option descriptions and the default plain.

### Known limitations

- Raw HTML in an explanation is shown as text, and an image in it is shown as a link to the image; pictures belong on options.

### Rollback

- An older app shows a Markdown explanation as plain text, with its asterisks, dashes and indentation as typed. Nothing breaks and nothing stored changes: the question text is the same string either way.

## Maintenance review

App: the card's description renders through the app's existing Markdown renderer (the one chat messages and plan cards use), fed the question's own forge shorthand through a new ForgeShorthandValueProvider; an agent's text is made safe first (raw HTML escaped outside code, images turned into links, the earlier round bullet read as a list). Unstructured text keeps the earlier formatter. Server: only the update_questions tool's descriptions and the question guidance text change, plus the matching field description in the protocol schema; no wire or stored-format change.
