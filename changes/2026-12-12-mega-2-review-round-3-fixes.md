### Fixes

- A provider's own sign-in that nobody chose keeps being checked again, every 15 minutes after the first two retries, while its check keeps failing the same way.
- The usage list never sends a row or an Automatic pick for a provider switched off just before the reply is sent.

## Maintenance review

Group fixes from the third group review. The found sign-in recheck is scheduled from its attempt count when each attempt finishes, whatever the attempt published, because a repeated identical failure leaves the same entry; the schedule is cleared on a provider configuration change. The usage reply's last switch check now runs in the request handler, after its last await and right before the send. A pick that is switched off at that moment is left out of the reply rather than reported as no account. Covered by one snapshot-manager case (two identical timeouts, then a third check) and one catalogue case (a switch between the last check and the send), each failing before its fix. README overview and onboarding are unchanged.
