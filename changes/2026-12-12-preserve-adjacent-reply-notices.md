### Fixes

- Keep a command or daemon error separate when it immediately follows an assistant reply

## Maintenance review

Updated “Message times and reply models” to cover adjacent notices during live streaming, history projection and paging. Regression tests exercise app hydration, response copying and server projection. The notice check uses existing timeline text and metadata, so the wire schema stays compatible.
