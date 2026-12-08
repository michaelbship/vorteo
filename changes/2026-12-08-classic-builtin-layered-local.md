### Improvements

- Local only: the built-in Classic appearances take the layered look the owner picked: quieter side panels, cards and menus that lift, softer lines, and a selected row and active tab shaded in grey rather than coloured.

## Maintenance review

Owner-local commit on the local merge branch, colours only: the Classic palettes and three theme colours (`surfaceSidebarSelected`, `surfaceSelectedTab`, `surfacePanel`) through the selection and panel tokens. No layout or component change. Faint text moves to #979b9a (dark) and #606066 (light) and light muted text to #52525b, so every text tone reaches 4.5:1 on the canvas, side panels, cards, inputs, the selected row and the active tab (lowest: dark faint 4.82:1, light faint 4.52:1). The "Classic appearances" inventory entry and the design guide's palette note describe the look. The built-in Classic tests still pass. Not for the maintainer; the same colours reach others through the Paseo Classic add-on. Source only; not published or installed.
