import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CLASSIC_THEMES } from "./client/themes.js";

export default function contribute(client: PluginClientContext) {
  for (const { theme, paletteOnly } of CLASSIC_THEMES) {
    try {
      client.addTheme(theme);
    } catch (error) {
      // A client without the optional theme fields refuses them; offer the colors alone. Say so,
      // so a mistake in the theme itself does not pass silently as an old client.
      console.warn(`[classic] ${theme.name} needs a newer Vorteo; using colors only.`, error);
      client.addTheme(paletteOnly);
    }
  }
  return () => {};
}
