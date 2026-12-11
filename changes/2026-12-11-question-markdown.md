### Improvements

- An Open question's explanation is now Markdown, in the Open questions card and in the Factory owner panel: paragraphs, bullets with indented sub-bullets, numbered steps, **bold**, _italics_, `code` and links, at the card's compact muted size. Web addresses and forge references such as #123 still open as before. A single unstructured paragraph, as most older questions are, keeps its earlier layout, split at sentence breaks.
- A line break in an option description or a recommended default shows as one; a written answer whose default has a line break opens as a multi-line field.
- Agents are told to write the explanation as Markdown (short paragraphs, bullets with sub-bullets, numbered steps, bold for the key point) and to keep the question to one plain line and option descriptions and the default plain.

### Known limitations

- No image of any form loads from a question's explanation, in the card or the Factory panel: an inline or reference-style image, one with any title or with its address on the next line, and an HTML `<img>` all show as a link to the picture. Raw HTML follows the chat renderer: simple tags such as `<b>` and `<a>` become formatting, others are dropped. Pictures belong on options. (`question-why-no-images-raw-html`)
- Whether an explanation is Markdown is a guess from its text: a line break, a list line, a heading, `**bold**`, code or a link. An older question with a line break therefore loses its sentence split, and a stray `**` or backtick pair in prose is read as formatting. Single `*` and `_` are not counted, so `Matches *.txt and *.md files.` reads as written. (`question-structure-misreadings`)
- When a written answer's recommended default has a line break, its field is multi-line, so Enter adds a line instead of sending; the Send button still sends. (`question-default-newline-enter`)

### Test notes

- Image safety is enforced by the Markdown renderer on its own parse tree: a `noImages` option, off by default so chat is unchanged, that the question card and the Factory panel set. Each image form has a unit test that parses the prepared source back and finds no image, and a browser test that renders it on the card and sees no image element and no request to the test host.
- In the first commit's red run, two of the browser tests failed because the new component export and provider did not exist on the base ("Element type is invalid"), not because of the rendering. The other red results were behaviour.

### Rollback

- An older app shows a Markdown explanation as plain text, with its asterisks, dashes and indentation as typed. Nothing breaks and nothing stored changes: the question text is the same string either way.

## Maintenance review

App: the card's description renders through the app's existing Markdown renderer (the one chat messages and plan cards use), fed the question's own forge shorthand through a new ForgeShorthandValueProvider; the earlier round bullet is read as a list. Unstructured text keeps the earlier formatter. Images are refused by the renderer itself (`noImages` in prepareMarkdownSource, which sees every image node after its HTML pass turns `<img>` into one), not by a separate line check. Server: only the update_questions tool's descriptions and the question guidance text change, plus the matching field description in the protocol schema; no wire or stored-format change.
