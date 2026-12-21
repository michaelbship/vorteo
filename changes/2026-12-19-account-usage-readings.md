### Improvements

- Agents can read cached account and model-pool usage with the read-only `get_account_usage` tool. Google accounts report Gemini and third-party models (Claude and GPT through Google) separately, with sample age, worker holds, model caps, reset times and prepaid credit. The tool draws no line below 100 percent.
- Google usage checks refresh every five minutes under normal sampling, even when the previous check was slow.

### Fixes

- Google threads show the account and reset time when Antigravity reports a third-party usage limit, even after a tool ran, and quoting the warning in a longer reply leaves the turn complete. Workers and Factory profiles can still launch Gemini while the third-party allowance is out.
- The usage-limit resume pass reports a wait only when the account order has no move, and fast mode blocks a move only on Claude.

## Maintenance review

Server and plugin SDK, no wire change. New `account-pool/account-usage.ts` and the MCP tool's read-only hint; `model-windows.ts` keeps account and third-party hold ends apart (`LaunchUsageLimits`) for the quota gate, worker placement and launch checks; the ACP transformer receives the final assistant message, which the Antigravity plugin uses to recognise a standalone warning. Rebuilt on upstream main from the earlier account-usage, Antigravity usage-stop, Google worker allowance and automatic account check work; the 85 percent weekly flag the earlier tool had (`softStop`, `weekly_threshold`) is left out by the owner's rule that an account is used until it is used up; a test pins 84.9, 85 and 85.1 percent as usable. Inventory: "Read-only quota reporting for agents" added, "Quota stops and schedule admission" updated; the agent guide gains "Account usage for agents". README overview and onboarding are unchanged. Test comments name the behaviour they cover.
