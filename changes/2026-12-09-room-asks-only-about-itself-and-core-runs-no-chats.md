### Security

- A room may ask the coordinator only about itself: health, capabilities, its admissions, its own Claude sign-in recovery, its own restart and that restart's receipt (`ROOM_ROUTES`). Any other request from a room, a Host-level one included, is refused at once with its reason and never queued for the owner.
- A Host daemon whose unit sets `PASEO_NO_CHATS` runs no chats: it keeps no provider client, refuses every chat and reports `chatsRefused` in `server_info`. With `host.chats: "refused"` the coordinator refuses a Host daemon that does not report it. Any non-empty value refuses chats; an unset or empty variable runs them as before.

## Maintenance review

Updated the "Environment network gate" entry in `docs/vorteo-customizations.md` and the "Plain-systemd rooms" section of `docs/execution-installation.md`. Wire change: one optional `server_info.chatsRefused` field, sent only when true; older clients ignore it and older daemons omit it. Installations without the variable and the setting, and Docker Dev, are unchanged. The app still offers the Host in the environment chooser when it runs no chats; the daemon's refusal is the wall. Source only; not installed, and no room has run.
