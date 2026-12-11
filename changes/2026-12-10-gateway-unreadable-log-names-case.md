### Fixes

- The warning for an unreadable gateway definitions file now says which case happened, because the right recovery differs.
  - At start: "Gateway definitions could not be read when the coordinator started (…); it was moved to <path>. Saved gateways are paused and their keys stay on the Host. To restore them: stop the coordinator, fix the cause, rename the moved file back to gateway-definitions.json, then start the coordinator."
  - While running, with gateways saved: "Gateway definitions could not be read while the coordinator was running (…); it was moved to <path>. This coordinator still holds every saved gateway and writes them to a fresh gateway-definitions.json now. Do not restore the moved file, which is older: move it to an archive folder."
  - While running, with none saved: "… This coordinator holds no saved gateway, so nothing is lost. Move the moved file to an archive folder; until then, a restart pauses gateway saving."
- A gateway definitions file that becomes unreadable between the start check and the start read now pauses the gateways as well, instead of loading none without the pause.

### Test notes

- `settings/runtime.test.ts` asserts each message in its case, and that the gateways held while running are written to a fresh file that loads them again.

## Maintenance review

Recheck 5 should-fix for model gateway accounts: the unreadable-file warning was the same for both cases, and suggested restoring a moved copy that could be older than a fresh file. Log text and one start-path edge only. Nothing stored or sent changes. README overview and onboarding are unchanged.
