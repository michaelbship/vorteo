### Features

- Settings › Accounts lists each provider's accounts in one order you control, with Move up and Move down. The account picker lists them in the same order in every environment, including for accounts never moved by hand; on installations whose accounts had no stored order, the picker's order may change once to match Settings.
- Threads can move along that order when their Claude account runs low. Turn on "Move threads in this order" under Settings › Accounts › Claude. Before your next message, a queued message or a continuation after a usage limit, a thread whose account has 1% or less left moves to the next account in your order with usage left. Only a Pro or Max plan with extra usage off takes a moved thread, so a move never bills per use.
- When every account in your order is out, a thread stopped at its limit waits for the first one to come back and says when it will continue. Nothing asks you to choose a paid account.
- If an account the order moved a thread onto later shows it would bill per use, the thread's next turn moves on to another account in your order or waits in the thread's queue, saying why (including while an idle runtime is closing). A message with images that has to wait is not sent, and stays in the composer with its images, and a due schedule on that thread—loaded or unloaded—waits without using up an occurrence.
- While moves are on, the usage panel shows one "Moving in order" line in place of "Best now", saying where threads go next or until when they wait. While moves are off, the panel is unchanged. Settings says why threads never move onto an account when its reading shows the reason. Scheduled runs do not move accounts yet.

### Fixes

- Accounts connected through Settings count as accounts threads can move between. The earlier version required a field that connected accounts never carry, so no thread ever moved.

## Maintenance review

The `docs/vorteo-customizations.md` entries "Account order selection" and "One account order" and the "Account order" section of `docs/protocol-compatibility.md` describe the order, the projected places, the mover, the shared `accountOrderMoves` setting with its paired files and the `usage.account_order.status` read. README overview and onboarding are unchanged: moves are off by default and live in Settings.
