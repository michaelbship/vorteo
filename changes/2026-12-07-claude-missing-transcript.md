### Fixes

- A Claude thread whose saved conversation is gone, because Claude deleted its transcript after its cleanup period, no longer sends the message into a conversation Claude cannot find. Nothing is sent, the message stays in the box, and the composer says the earlier conversation is gone and offers **Start a new Claude session here**, which continues in the same thread without the earlier context and leaves a note in the conversation that stays after a reload.

## Maintenance review

Accounts and reusable workflows gains "A Claude thread whose saved conversation is gone". The send reply's optional `refusal` gains the kind `native_session_missing` with an optional `canStartFresh`; the profile-switch timeline item gains an optional `nativeSessionLost`; a new `agent.native_session.start_fresh` request is gated on the `agentNativeSessionStartFresh` capability. The check costs one file lookup before a turn that must resume a saved conversation and lets the turn through when the lookup itself fails. Known limit: with durable sessions turned on (off by default), Claude runs in the session host, which does not forward the check yet, so those threads behave as before. README overview and onboarding are unchanged.
