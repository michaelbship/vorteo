### Features

- Auto-link embedded `http://` and `https://` URLs and Markdown links in user-facing descriptions across Open questions, tool approvals, Journal entries, Goal objectives, Task checklist details, Alerts, Sidebar callouts, and Factory status notes.

## Maintenance review

Added a shared cross-platform `LinkedText` primitive and pure URL segment parser (`splitLinkedText`) that leaves trailing clause punctuation outside links, preserves balanced parentheses inside URLs, ignores non-HTTP(S) schemes, and routes clicks safely through `openExternalUrl`.
