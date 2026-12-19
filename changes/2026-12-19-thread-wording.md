### Improvements

- The interface calls one conversation a thread everywhere: New thread, Archive the current thread, Thread not found, No threads yet, Copy thread id and the other labels, dialogs, shortcuts and translations that said agent, session, chat or task. Agent now means only the AI worker that runs a thread's turns.

## Maintenance review

Interface copy in all nine translations, hard-coded labels and their tests, and the glossary's Thread and Agent entries. Labels that also name a workspace keep their current wording. Code, the wire, MCP tools and the CLI keep `agent`. No behaviour, protocol or storage changes. README overview and onboarding are unchanged.
