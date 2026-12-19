### Features

- A theme with `affordance: "hairline"` now frames the sidebar toolbar and footer buttons, the git split button and task-card icon actions at rest.

## Maintenance review

App and docs; no protocol, daemon, SDK or storage change. Adds the hairline branches behind `useIsHairlineAffordance()`: a 1px border on the sidebar toolbar and footer icon buttons (not in the narrow rail), on the sidebar collapse button, on the git split button and on its menu-only trigger; a 4px gap between framed sidebar toolbar buttons and between task-card heading actions on pointer layouts; and a framed 28px task-card icon action. The sidebar toolbar counts the gap per button when it decides how many buttons fit, so framed buttons never overflow. The stock path keeps the original expressions: each changed default-path line is a hairline condition whose other side is the original. No theme sets `affordance` yet. The "Plugin theme frame and control style" inventory entry lists the framed controls. Focused tests for the touched files pass; nothing new is asserted, because the change is paint and spacing. README overview and onboarding are unchanged. Source only; not published or installed.
