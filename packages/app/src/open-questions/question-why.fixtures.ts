/**
 * Real `why` texts from the coordinator's Open questions (11 December), verbatim, for the tests
 * of how the card lays out a question. Three use line breaks, "-" bullets and a numbered list;
 * the legacy one is a single paragraph, as most older questions are. NESTED is written for the
 * features the card did not show before: sub-bullets, bold, inline code.
 */
export const WHY_NUMBERED_1D6F3A8C = `This is the last step of the LiteLLM milestone. Only you can do it, because the key is in your 1Password and no agent handles it.

Steps, on Vorteo Rapid:
1. Reload the tab once.
2. Settings, Model gateways, Add model gateway.
3. Address: http://nixy-vps.tail34585.ts.net:4000, and tick Allow unencrypted HTTP (the link runs inside Tailscale).
4. Paste the key from 1Password, Agent Keys / LiteLLM-Key-Vorteo.
5. Press Test.
6. Optional: in the gateway's model list, switch off every model except claude-sonnet-5-5. If you skip this, the thread uses whichever model the gateway lists first.
7. Save.
8. Open a new thread and press the gateway account in the Account step.
9. In the Profile column, press "Default" if it isn't already selected. Its line should show the model.
10. Send one short prompt, such as "Say hello in five words".

What to expect:
- Right after Save, the gateway may briefly show "Host has not received the current keys yet. Retrying." It should clear within seconds.
- These steps come from reading the installed code; nobody has run them in a browser on Rapid yet.
- Do this before profiles is installed: the steps describe today's new-thread screen.

If the gateway account only highlights and nothing changes, or anything else looks wrong, pick "Something failed" and say what you saw. A screenshot helps.`;

export const WHY_BULLETS_7E2C9A41 = `This is about the profiles update, which is not installed yet.

What you've decided so far:
- "New threads open on" is set to Last used overall. Its hint says to pick Last used subscription to skip a paid gateway.
- On 9 December you said last used should be "whatever they last use".

With profiles, a new thread follows your account order unless you choose an account. The question is whether using the gateway counts as choosing it for the next thread too.

If you pick "run on the gateway", it repeats:
- Each gateway thread is again the one used last.
- So every new thread keeps opening, and billing, on the gateway until you press another account or switch the setting to Last used subscription.
- After any thread on a subscription, your account order decides again.

The test build currently does the recommended option. Nothing installs without your approval.`;

export const WHY_BULLETS_8B2E5C71 = `Three pieces are reviewed, and each passed a real rollback test against what Rapid runs today:
- Account order: Settings › Accounts order decides the picker and automatic moves. Moves stay off until you switch them on.
- Gateway follow-up: a clearer log message, and a Settings notice when saved gateways are paused.
- Profiles: one shared profile list, the new editor, and new threads that follow your model order and account order. No paid account is used unless you chose it.

All three exist as one tested build.

Before you choose:
- Profiles can't install until you answer the two account questions (gateway used last; workspace default).
- Each install restarts Rapid once running turns finish, which takes about a minute.
- Run the live gateway test before profiles goes in, because its steps describe today's new-thread screen.`;

export const WHY_LEGACY_PARAGRAPH = `Nothing is installed on Rapid without your approval. The build combines account order with the gateway build already on Rapid. The independent reviewer says ready to install, with nothing left to fix. A real rollback test passed in both directions against the build now on Rapid: the installed Vorteo starts and works on the new settings files, and nothing is lost when updating again. What you get: Settings, Accounts order decides both the picker order and the order of automatic moves; Quotas shows status only; a "Move in order" setting that is off until you turn it on, so nothing moves by itself after the install; and "Ask me" when the last account runs out. Gateway accounts are never chosen by an automatic move and have no position in the order yet; they appear only as an "Ask me" choice with cost wording. The install restarts Rapid once running turns finish, which pauses every thread for about a minute. It does not depend on your gateway test, but if that test later needs a gateway fix, that would be a second restart.`;

export const WHY_NESTED = `Both builds are ready. **The install restarts Rapid once**, after running turns finish.

What changes:
- Account order
  - Settings › Accounts decides the picker order.
  - Automatic moves stay *off* until you switch them on.
- Profiles
  - One shared list, edited in \`Settings › Profiles\`.
  - Fixes #840 and the [rollback test](https://example.com/rollback) passed.

To approve:
1. Read the change list above.
2. Press **Install**.`;

/** A long single paragraph of forge references, as the earlier layout splits it (forge-links). */
export const WHY_DENSE_REFERENCES =
  "Autonomous intake is paused (25 unstarted ready issues, cap 4). " +
  "#840 fixes preview wrapper duplication in preview-broker-client.mjs with full unit test coverage and zero overlapping PRs. " +
  "#820 adds keyboard navigation for Open Questions cards. " +
  "Still excluded: #819 and fork PR #815.";
