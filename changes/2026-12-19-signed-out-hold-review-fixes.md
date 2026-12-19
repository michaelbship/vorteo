### Fixes

- Keep a signed-out account held when its usage reading is only a repeat from a rate-limit back-off, so its queues are not released without proof.
- Stop a failure left over from an old sign-in from holding an account you have just reconnected.
- Show the signed-out notice only once work is actually held, not after a single refused usage check.
- Refuse threads, workers and turns that agents start on a signed-out account, while your own sends still go through.
- Deliver the sign-out alert when the sign-out is found while the daemon is starting.

## Maintenance review

Independent review of the signed-out account hold found these before its first delivery, so none reached an installation.

Evidence. The registry now rejects cached usage readings in both directions: one rebuilt from past limit messages and the last good reading a source repeats while it backs off (detail id ending in `-rate-limited`). The usage service discards a read that was invalidated while in flight, before caching it or handing it to the registry. The registry remembers when each account last signed in and ignores a failed turn that started before then, or whose start is unknown. Codex stamps `sign_in_required` only while `auth.json` is the file the turn started on, and its wording matcher no longer accepts "refresh token is valid".

Hold marker. `ProviderUsage` gained optional `signedOutSince`, set only while the account is held. The app's notice reads it; `authRecovery` alone still offers Reconnect elsewhere. The capability has not shipped, so no shim is needed.

Launch paths. Run options carry `origin: "agent"` for turns an agent or the daemon starts. Those are refused on a held account before reaching the provider, as are new threads and workers the owner did not start. Agent messages already accepted are deferred and retried, new ones are refused with the reason, finish notifications join the caller's queue, and Factory reads the refusal as busy. Owner sends and queued prompts are unchanged.

Alerts and shutdown. Sign-outs found before the notification sender exists are kept and sent once it is ready. Both shutdown paths wait for the registry's last write.

Regression undone. The first version awaited on every failed turn before recording it, so a caller waiting for a turn to start could see it running and report a failed start as queued. Only a usage-limit failure waits now, as before.

Checked with 1,870 focused server cases across the registry, usage service, Codex usage source, launch admission, agent messages, finish subscriptions, Factory, schedules, profile switching, queues and the agent manager, 267 MCP cases and 13 app cases. Alerts were tested with a fake sender only. Not checked: delivery to real devices, the notice against a truly signed-out account in a live browser, and the agent-message deferral through a live websocket server. Known limits: messages deferred for a held account resume up to 30 seconds after sign-in; a restart recovery skipped for a held account is not retried after sign-in; an alert raised during startup is still sent if the account signed back in before the sender was ready. README overview and onboarding are unchanged.
