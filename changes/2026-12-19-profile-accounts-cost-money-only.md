### Changed

- A profile's model line names one exact account only when naming it is the consent to spend: a model gateway, or an account the payer policy admits only when a profile names it. A line saved naming a subscription account (a plan or a metered sign-in) is now served by any account of that type, in the owner's account order.
- A profile names no account for its helpers. The profile editor no longer shows **Worker account**, offers every eligible worker profile, and keeps a saved value as it is; launches ignore it, and the helper instruction tells the agent to let the daemon choose the account.

## Maintenance review

- The rule lives in `servesProvider` in `account-order/profile-route.ts`; the route still reports the line's own provider, so the line's effort and mode still apply. Saved lines and `workerAccount` values are not rewritten (`COMPAT(workerAccountIgnored)` in `provider-preferences.ts`). Limit: an older Host keeps honouring saved values until the profile is saved again. No capability gate.
- Tests: router rows A2 to A5 (including a metered account), worker choices without an account filter, and the existing installation, form and shared-edit cases now check that a saved worker account is kept and not used. `docs/agent-presets.md` and the inventory are updated. README overview and onboarding are unchanged.
- Fix: a chat-only profile that names a worker no longer tells the thread to supervise workers through a tool it does not have (`supervisionInstructions`; test in `profile.test.ts`).
