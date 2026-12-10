### Maintenance

- Vorteo Rapid's line takes in the maintainers' main up to release preparation 26.12.901 and the Mac's accepted combined line (native compiler for release builds, journal lock without a helper on macOS, steadier server tests).

## Maintenance review

Upstream merge of origin/main 1370785a7 into the Rapid line. Nine conflicts, all in the app; resolutions keep the owner's behaviour where both sides changed the same thing: the profile control keeps the split usage ring with its number and hover detail (the maintainers' provider icon inside the ring is not taken; their provider icon when no ring shows, quieter label, tighter spacing and removal of the Host/Dev badge are taken); the turn footer keeps one line with arrival time, duration and model, with the maintainers' row height and tabular figures; the Subagents card keeps the line's version, which already holds the maintainers' nested-button fix. The upstream test for the icon-in-ring was changed to the kept ring. README overview and onboarding are unchanged; the customizations inventory still describes the kept behaviours.
