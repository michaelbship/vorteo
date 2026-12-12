### Fixes

- Settings, Providers: a connection whose switch reads off now shows only "Off". It no longer shows a red error, a usage line, notices or a Connect, Reconnect or Add account button, even when the daemon still reports a failure for it, such as a signed-out built-in Claude sign-in. A connection just switched on reads "Checking" until its daemon catches up, instead of "Disabled" or a stale "Needs sign-in" with Reconnect. In Environment access, an off connection's environments show no status line.

## Maintenance review

Updated the provider management entry: an off connection's row reads "Off" with nothing else and has nothing to open, and a connection whose daemon has not caught up with its switch reads "Checking" instead of "Disabled". The daemon still checks a built-in provider with no saved choice; that is unchanged here.
