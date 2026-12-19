### Features

- Classic Dark and Classic Light frame clickable controls at rest (`affordance: "hairline"`).

## Maintenance review

Built-in plugin and docs; no protocol, daemon, SDK, app or storage change. Each Classic theme gains `affordance: "hairline"`, so its clickable controls show a quiet 1px frame at rest and passive counts and badges go flat. Nothing else in Classic changes: its palette, status family, shape and floating frame are as before. This commit stands alone and can be dropped without affecting the others. The "Classic themes" inventory entry mentions the controls. A client that predates the field drops it and keeps stock controls. README overview and onboarding are unchanged. Source only; not published or installed.
