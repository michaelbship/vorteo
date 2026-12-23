### Fixes

- The desktop browser pane's selected annotate or screenshot tool draws its icon in the theme's accent text colour, so it stays readable on the new selected tint.

## Maintenance review

Desktop app only (`desktop/browser/pane/index.electron.tsx`); no protocol, daemon, SDK or storage change. **Visible change in every theme, paired with the selected-tool tint fix:** take or drop the two together. With the tint now painting, an icon in the plain accent sits on a tint of the same hue; in Classic Dark its contrast against the tint is 2.61:1. The selected icon now uses `accentText`, the colour each theme provides for accent-coloured text and glyphs: the bright accent in dark built-in themes, the accent or a darker variant in light ones. The idle icon is unchanged. No test added: paint only. README overview and onboarding are unchanged. Source only; not published or installed.
