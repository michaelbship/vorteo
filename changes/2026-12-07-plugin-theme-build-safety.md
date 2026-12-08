### Fixes

- A plugin theme with an 8-digit hex border or accent no longer takes the whole interface down when its plugin loads, and a plugin theme whose colors cannot be built is left out instead.

## Maintenance review

App only; no protocol, daemon or plugin SDK change. The theme schema has always accepted 3-, 6- and 8-digit hex colors, but building a theme threw on an 8-digit border, accent or foreground, and every installed theme is built while the app renders, selected or not, with no error boundary. `hexColorWithAlpha` now drops an 8-digit color's own alpha, status badge tints build from the opaque form of any accepted hex color (built-in tints are unchanged), and `collectPluginThemes` leaves out, with a warning, a theme whose colors still cannot be built; other errors propagate. The plugin guide, the public reference and the "Plugin theme refinements" inventory entry describe the accepted hex forms and correct the forward-compatibility wording: only added fields are ignored. One case in the plugin theme test covers every hex form and a theme that cannot build; the colour mapping case is trimmed to one mapping. README overview and onboarding are unchanged. Source only; not published or installed.
