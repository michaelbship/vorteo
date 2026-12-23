### Features

- New layout setting, Composer on small screens (Appearance, Layout): choose Floating for a compact composer with a roomier draft area and a row of shortcuts to thread cards. Queue and Send appear when there is a draft, and Stop stays available while a turn runs. It applies at phone width, also in a narrow desktop window. Off unless set.

## Maintenance review

App only. Registers `composer` (`docked`, `floating`) with its strings and search entry. Docked keeps the existing composer and tiles. Floating applies only at compact widths, through one gate (`usePhoneLayout`); wide layouts and the fullscreen editor keep their composer. It moves the focused thread's cards into a sheet, reusing the adaptive sheet and the card column, and keeps the queue and approvals inline. The composer rules cover empty drafts, available actions and fullscreen editing, and every card a thread has stays reachable through the sheet, with a plain door when it has none. States that arrive with other changes (held on usage, unfinished work) are not used; the cards read the states that exist here. Tests: the phone rules suite, the composer layout suite and two Chromium cases at 390 px (the stock row, and Floating's Queue for an idle draft). Updated the "Layout settings" inventory entry. README overview and onboarding are unchanged. Source only; not published or installed.
