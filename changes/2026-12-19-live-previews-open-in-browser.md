### Fixes

- Open live preview links in your browser again. Since 26.12.1706 a running preview could open inside Vorteo, in a sandboxed frame that kept it from behaving like the full application it is.

## Maintenance review

Live previews: 26.12.1706 let a link to a running private service open in the in-app full-window viewer when its origin matched one ready broker reservation in the workspace. That covered three entry points: every Live previews row and its extra route links, published `url` artifacts in the conversation, and plain Markdown links in a reply. The owner wants managed previews outside Vorteo, so all three use the browser again. Removed `service-window.tsx`, `LiveLinkContext`, `privateServiceUrl` and the two cases that tested them. Saved web pages, slide decks and images still open in the in-app viewer, and the existing link case already asserts that a `url` artifact goes to the browser tab. Interface only; no server or protocol change. README unchanged. Not installed.
