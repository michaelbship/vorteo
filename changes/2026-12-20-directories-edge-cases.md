### Maintenance

- The Directories page offers Merge only on a Host that can move threads, never moves a subagent away from a starter that stayed, and stops at a disconnect. It never offers a protected, standing or busy record as empty, and says open terminals close when an empty record is archived.

## Maintenance review

Edge cases of the Directories page and the By directory list:

- Merge is gated on `features.agentMove`, in the screen and before any move.
- A move names the moving thread that started it. `runMerge` skips a subagent whose starter was not moved, and stops for good at a disconnect.
- An empty record excludes protected and standing records and those with a running script or setup. The archive confirmation says open terminals close.
- Invalid dates sort last.
- Paths lose every trailing slash, blank paths are skipped, and a blank repository name falls back to the folder name.
- Add directory opens the Host-scoped add-project flow. The owner confirms before "Updating" shows, and the screen is keyed by Host.
- By directory lists each daemon once, labels daemons when there are several, and demands each daemon's directory.
- Merge results trim blank titles and say "No thread was moved". The page shows disconnected, loading and empty states, and truncates long names.
- Tests: rows P1 and P6 to P9 change with the code, and each case above gains a row.

Revised the Directories inventory entry. README overview and onboarding are unchanged.
