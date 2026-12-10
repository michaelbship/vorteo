### Maintenance

- Shorten the server suite's longest test and steady three that failed only on a busy machine: the retained-verification reader limit is a parameter (default unchanged at two minutes, never longer), so its test proves the kill in three seconds; two tests get limits that hold under load; and the Hub test harness starts its daemon without built-in plugins or providers it has no stand-in for.

## Maintenance review

`verifyRetainedRenewal` takes the isolated reader's limit as a last parameter. The default is the exported `RETAINED_VERIFICATION_TIMEOUT_MS` (120,000 ms), no product caller passes one, and a limit above the default, zero or not a number is refused, so the limit can only be shortened. One test pins the default and the refusals. Test-only otherwise: `workspace-git-service.observation.test.ts` waits up to 15 s instead of 1 s for conditions that end the wait as soon as they hold; one `claims.test.ts` case that starts git over 200 times gets 60 s; `hub/test-utils/relationship-harness.ts` passes an empty built-in plugin loader, as the shared test daemon does, and disables built-in providers it supplies no client for. README overview and onboarding are unchanged.
