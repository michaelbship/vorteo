### Features

- The daemon forecasts each quota window's pace from the usage it records over the last quarter of the window: the last 42 hours of a weekly window, the last 75 minutes of a five-hour one. The Quotas card, the sidebar footer chart, Best now and the Usage screen all draw and name the same run-out from it, so a burst after a quiet stretch warns before the reset instead of hiding in the week's average.
- A window that has just reset keeps the account's recent pace instead of showing no pace until a tenth of it has passed. Grok, Kimi and other windows whose provider states no length are paced by their name, as the app did before.

### Maintenance

- `npm run backtest:quota-pace` in the server package scores pace rules against a daemon's recorded usage history; its result chose the forecast's span and weights.

## Maintenance review

Daemon, protocol and interface. Usage windows gain optional `lengthMs` and `forecast` behind the new `providerUsageForecast` capability, and the daemon sets the existing `runsOutAt` and `shortfallPct` from the forecast, so older apps and the CLI show the same run-out. The app reads the capability once where it builds the usage view; older daemons keep the earlier rule, tagged `COMPAT(providerUsageForecast)`. The Factory overview's sample quota rows gain a level pace. The Open questions inventory entry (both copies) describes the forecast, its backtest and the run-out in the spoken summary; the protocol compatibility guide has a Quota pace forecast section. No new provider call: the forecast uses the history the daemon already records each minute. A reading served again while its provider backs off keeps the run-out it had, and a window with no forecast carries no run-out. The backtest ran on one installation's 6.3 days of history; its sample is small and the span should be rechecked on a longer one. README overview and onboarding are unchanged. Not installed.
