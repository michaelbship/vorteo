### Features

- Bring in conversations: Settings, under Projects, opens a four-step sheet that brings in several Claude Code and Codex conversations from the Host at once. Found counts what each program has; Choose offers Recent (the last 30 days), Everything or Let me pick by project; Check shows the Host's own plan, each project now and after, before anything changes; Done counts only the conversations the Host verified, names each failure with a retry, and opens each project.
- The run brings in exactly what the Check step listed. Conversations already in Vorteo, archived in Vorteo, still open elsewhere or from a folder that is gone are shown and left out, with a line saying why; Done says separately which changed after the check, which could no longer be found, and which have a thread that could not be confirmed.
- A run keeps going and keeps its result when the sheet or Settings closes. Try again waits for the Host to be reachable and resends only conversations with no thread.

### Maintenance

- The sheet needs a Host that advertises `conversationImport`, decided when it opens; with an older Host the same entry opens the single-conversation import sheet. Existing Import session entries are unchanged.
- Host answers come through `useFetchQuery`, keyed by the choice they answer; the steps are one file each under `components/import-conversations/`, drawn with the settings card and the design rules' type scale.
- Every plural string has a base key in all nine languages, so a count form a language lacks falls back to that language, not English. Text for the eight languages other than English reuses the design's earlier translations where the wording is unchanged; the new lines have not had a native review.

## Maintenance review

Updated the Bring in conversations entry under Projects, devices and interface in the customizations inventory. Interface only, on the requests the daemon commits added and the model in the previous commit. Reworked after an independent review: five sheet scenarios cover the stale check, the plan sent, left-out projects at Done, retries after a lost connection, and Try again while unreachable; each fails on the first version of these screens. A browser run with one project failing to save showed full Host error paths filling a phone screen, so each line in the Done lists now stops at three lines. README overview and onboarding are unchanged. Source only; not installed.
