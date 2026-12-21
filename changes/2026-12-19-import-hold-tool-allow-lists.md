### Fixes

- A thread brought in from a folder can, while held, use only tools that read or write its own journal, checklist and questions, and other threads' tools can only read it. Plugin tools and tools added later are refused until they are classified.

## Maintenance review

Inverts the hold's agent-tool deny-lists into classes (`HELD_TOOL_CLASSES`: read, self, acting) and refuses anything unclassified. Another thread can no longer stop, archive or move a held thread through tools, whether the tool names one thread or a list of them (`move_agent`, which refuses a held thread, or one whose record cannot be read, on its own line while the others move), or archives the workspace that holds it (`archive_workspace`); the owner's own app still can. A second test walks every tool's input for fields that name a thread, one thread or a list, and shows it reached both kinds. The hold refuses when it cannot read a thread or schedule; only "no such thread or schedule" lets a request through. A test fails on any catalog tool without a class. What a held caller may use is one named condition. No wire changes. The trust hold inventory entry is updated. README overview and onboarding are unchanged.

Schedule tools reject existing-thread targets at the target check. The test verifies that update, resume and run once never execute for a schedule targeting a held thread.
