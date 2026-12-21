### Improvements

- Usage shows every kind of limit an account has: a 5-hour burst, the 7-day week, a cap for one model family, prepaid credit and an out or waiting state. Each has its own glyph in the Quotas popover and the sidebar footer, spelled out on hover or touch hold, and stays quiet while the week is healthy.
- The composer's usage capsule splits its ring between the account's limit and the active model's limit, beside the provider mark.
- An out account shows a red floor line on its lane instead of a full-height bar, and labels under the footer previews stay neutral unless the account is out.
- Best now shows badges for separate windows or a model cap, with the regular reading in the reason line. An out row reads “Out” and its hover detail gives the reset time.
- Appearance › "Accounts shown by" picks App initials or Lab initials for the footer previews.
- Auto-detected Host sign-ins are named "<Provider> on Host", and an untouched one that is signed out leaves Settings instead of showing as an error. Long names fade at the edge.

### Fixes

- Google accounts with Gemini usage left no longer show as out when Claude and GPT through Google run out, and the composer ring uses the active model's allowance.
- When Claude reports only model limits, the account lane shows remaining usage while any family has room.
- Managed accounts without their own icon show the provider's mark.

## Maintenance review

App only. New `provider-usage/multi-limit.ts`, `multi-limit-badges.tsx`, `ring-reading.ts`, `components/ui/fade-text.tsx` and `components/provider-lab.ts`. The capsule is added to the existing PresetControls trigger. The Quotas panel keeps the existing account order line, which takes Best now's place while moves are on. Inventory: "Usage beside account selection" and "Quota pace and burn lanes" updated, "Several limits per account" added. README unchanged.

The lane drawing (red floor instead of a full-height bar, neutral labels) has no colour or geometry test; pictures show it. Its helpers are function declarations. Test fixtures use neutral account names. The Quotas browser case checks the extra model badge and the Out label, and the usage unit case checks the reset hover text.
