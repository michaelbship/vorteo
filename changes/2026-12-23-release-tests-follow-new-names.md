### Tests

- The browser tests that run at release look for the names the app shows now. They follow "thread" in place of "agent", "session" and "chat", the eleven Settings sections that each open as their own page, and the profile editor in Settings › Profiles.

## Maintenance review

Scope: `packages/app/e2e` only; no product code changes. These suites run on a schedule and for release tags, so the changes that renamed things did not show them failing.

- Words: the thread wording from #1123 and the question card's "Default after" note from #1124.
- Settings: the sections from #1133, and About & Help from #1151. Host & Updates has no Advanced group to open since #1151. The shared helpers open the right section, open Skills and Plugins from their rows in Tools & Skills, and go back through them on a phone. Checks that relied on every section being on one scrolling page now open the section they check. General no longer exists, so its content check is gone and its two parts are checked where they moved.
- Settings list: the exact list of sections ends with About & Help. The sections need a taller window than the scroll and font tests used, and the scroll tests now open sections that are on screen, because clicking a hidden one scrolls the list.
- Version check: the Updates details stand in Host & Updates, apart from About & Help since #1151, so its tests open that page. The weekly reminder is drawn with the page, so its test sets the time before it opens the page. Leaving a Settings section closes its details, so the check started from the version footer opens the Updates details to read its result.
- Direct connection: the shared helper waits for the form to fill in the page's address before it types, because typing sooner mixed the two about one time in three.
- Error screen: since #1110 a second Reload loads the whole page again at its own address instead of returning to the project picker, and the recovery test follows that.
- Removed with #1133: the version footer test no longer scrolls to another section. Upstream merges show only on an installation, so those tests open the demo's simulated installation.
- Removed with #1122: choosing a worker's account. The test still saves and reopens the chosen worker profile.
- Packaged installation suite: account switches from #1121, skill selection, the shared profile edit in Settings › Profiles, and the System button's name, which is plain while only decisions wait. The message check says "Legacy container" where the app stopped saying "Dev". Profiles have no environment switches since #1151, so the shared profile test sets the exclusion through the owner's API and checks that saving a new name keeps it. It needs a packaged installation, so these edits are checked by types and by reading, not by a run. Its model compatibility test still expects the old profile editor and needs a rewrite against such an installation.

No inventory entry is affected. README overview and onboarding are unchanged.
