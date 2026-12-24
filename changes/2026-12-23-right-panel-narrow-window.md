### Fixes

- The right panel button works in a laptop-width window again. Since Files and Changes left the panel, pressing it did nothing there, and Tasks, Journal and the Commit button could not be opened beside the conversation.

## Maintenance review

An opened panel used to count as open only while it held a card of its own; without one, the 1080px rule for a panel nobody opened decided. `isRightPanelVisible` in `components/split-container-panes.ts` now shows an opened panel whenever it has a card, the thread's own included. A panel nobody opened still shows only in a wide window. The unit case for a narrow window fails with the old rule. Updated the "Resizable conversation and card regions" inventory entry. The README overview is unaffected.
