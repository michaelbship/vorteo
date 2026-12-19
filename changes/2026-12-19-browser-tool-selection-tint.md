### Fixes

- The desktop browser pane now tints the selected annotate or screenshot tool. The tint was invalid CSS and never painted.

## Maintenance review

Desktop app only (`desktop/browser/pane/index.electron.tsx`); no protocol, daemon, SDK or storage change. **Visible change in every theme.** The selected tool's style appended `20` to `theme.colors.accent` inside a stylesheet. On web and in the desktop app, Unistyles passes that colour as a CSS variable, so the rule read `var(--colors-accent)20`, which a browser computes to transparent: the selected tool looked like the others. It now reads `accentSelection`, the same 12.5% accent computed from the palette in `finishTheme`, so the selected tool shows a faint accent tint. Checked in a browser on the offline Demo: `var(--colors-accent)20` computes to `rgba(0, 0, 0, 0)`. This commit stands alone and can be dropped without affecting the others. The "Plugin theme selection and panel colours" inventory entry lists the reader. No test added: the derived value is covered by the theme test and the rest is paint. README overview and onboarding are unchanged. Source only; not published or installed.
