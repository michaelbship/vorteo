### Fixes

- A Codex thread that another program has open, such as the ChatGPT desktop app, no longer fails with a raw "already has an active writer" error. The composer names the program, keeps the message, and offers **Try again** and **Continue in a copy**, which forks the thread with its whole history and sends the message there.

## Maintenance review

Accounts and reusable workflows gains "A Codex thread another program holds". The send reply carries an optional `refusal`, and a new `agent.native_session.continue_in_copy` request is gated on the `agentNativeSessionCopy` capability; older clients still read the reason from `error`. README overview and onboarding are unchanged.
