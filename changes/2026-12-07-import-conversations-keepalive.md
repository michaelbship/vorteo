### Fixes

- Bring in conversations: a long conversation, or a run waiting on the Host behind another import, no longer makes the app give up after 15 minutes while the Host carries on. The Host now says every minute that the run is still going.

### Maintenance

- Batch-import updates may come without an item: a keep-alive the daemon sends every minute while a run works or waits, only to clients advertising the new client capability `conversation_import_keep_alive`. The item field becomes optional, which widens the schema; older clients never receive a keep-alive.

## Maintenance review

Updated the Conversation import from the Host's folders and Bring in conversations entries under Projects, devices and interface in the customizations inventory. The client advertises the capability by default and skips updates without an item. The extended client test fails against the previous client, which passed keep-alives on as results. Limit: a conversation whose import truly hangs on the Host keeps the run waiting, and Stop waits for it; a per-conversation time limit on the Host would be needed to end that. README overview and onboarding are unchanged. Source only; not installed.
