### Maintenance

- Make two server tests hold on a busy machine: the skills controller test now looks for the save's transaction directory instead of waiting for a file-system event, and the hosted-restart tests retry removing their scratch folders.

## Maintenance review

Test-only. `orchestration-skills/internal/controller.test.ts` waited for a file-system event to know the save's transaction had started; on a loaded machine the event arrived after the transaction had finished, so the test's write landed too late and the save saw nothing to confirm. It now reads the directory in a loop. `session-host/hosted-restart.test.ts` removed its scratch folder once; a crashed worker or the host could still add a file, which fails with ENOTEMPTY, so the removal retries. No runtime change. README overview and onboarding are unchanged.
