### Maintenance

- Bring the published theme and performance updates into the accounts branch.

## Maintenance review

Keep the Quotas popover's aligned account rows, history lanes, reconnect controls and footer sizing alongside the separate allowance readings and model limits. Keep the upstream quota polling and signed-out account handling together with the accounts branch's Grok polling policy and serialized Claude sign-in upgrade. The existing quota browser walkthrough checks both the disclosure and the individual allowance readings. The previous accounts commits and their tests stay in history.

The inherited WebSocket test sessions model the closed device sign-in gate and per-socket client-type binding. The existing cross-provider rescue test verifies that the destination receives the history on its first turn, as in the published parent.

The Quotas rows keep the published column widths, Best now layout and two-line reason, reset-text flex and DayAxis. Allowance badges wrap in the compact column. Hovering shows the full reading on desktop. On phones, opening the account row shows each allowance and its reset date.

The Best now reason keeps the parent’s two-line layout. The accounts commits show badges there only for separate windows or a model cap, and show Out in the row with the reset time on hover.
