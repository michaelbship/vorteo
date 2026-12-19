# Native text selection

Keep completed assistant prose in one native text view so selection crosses paragraphs, headings and lists. The shared [Markdown renderer](markdown-renderer.md) owns that view.

## Thread handles

New phone builds expose `PaseoTextLayout` through `modules/paseo-scroll`. Only
message bodies and expanded output register for selection. A stationary long
press begins a range at a word. The thread draws two draggable handles and
provides Copy and Close. Tapping the list clears the selection. Normal scrolling
and link taps stay with the list and renderer.

Only bodies registered with the thread turn off the text view's own selection
gesture. Links still use the renderer's tap recognizer. An explicit jump to a
message or the end of the thread dismisses the range.

The bridge reads Android text layouts and iOS TextKit, including visible cells
whose parent announces the row to a screen reader. The Markdown dependency
patch exposes the cached iOS code layout and table cell text rectangles. It
also marks the Android language label as decoration and passes selection
settings into nested iOS quotes. Recheck those hooks on library upgrades.

On iOS, Fabric paragraphs and table cells use their rendered width. Both
platforms use UTF-16 offsets. Scroll containers clip the highlight and limit
which insertion positions a handle can reach. A collapsed prompt contributes
only complete lines above its preview edge. The inverted list orders the
selected bodies from oldest to newest. Moving a handle near an edge scrolls
the list and measures incoming rows. Offscreen rows keep their text for the
duration of the selection and drop their screen positions. Copy joins the
selected slices with blank lines. Buttons, timestamps and attachment labels
do not register.

A JavaScript refresh alone cannot add the native module. Older builds retain
per-view selection. Check new iOS and Android binaries on devices by holding
a word, moving both handles across user and assistant messages and past both
edges, copying, then checking links, scrolling and panel gestures after dismissal.
Check RTL text, emoji, clipped previews, code, tables and a reply that is still
growing. Check a long press inside a quote for a single pair of handles. Scroll
nested tool output and code horizontally and vertically. Check both handles at
line boundaries and verify copied code omits the header and line numbers. Images and non-text diagram surfaces supply no glyphs.

## Android inverted chat

Keep selection visibility handling in `modules/paseo-scroll`. Android's visibility
rectangles ignore list inversion. React Native decomposes Android's `scale: -1`
into rotation with positive `scaleY`, so test the composed matrix when deciding
whether those requests should move the viewport. Native tests must apply the
list's transform through React Native's view manager; assigning `scaleY` directly
misses that decomposition.

## Diagrams in lists and quotes

Single-view selection stops at a Mermaid diagram. Native extracts Mermaid fences into separate views because the library exposes no native block renderer override. A diagram inside a list or quote therefore appears outside that container, and its following prose starts a separate Markdown fragment.

Reopening a list marker or quote prefix on the following fragment cannot place the diagram inside the original container or continue its quote rule. Preserving the group requires a native block renderer hook or a host that owns the whole group. Keep native diagrams at the top level until that exists; nested grouping remains a known limitation.

## Leading inline images

Native image decoders do not support SVG badges, so the renderer shows their alt text. Pending images share the web placeholder: a reserved image box with a small centred image glyph; confirmed acquisition or decoding failures show alt text.

The native library classifies an image from the text preceding it. A raster image at the start of a paragraph uses block sizing even when text follows; the inline size setting only affects images the library recognizes as inline. Correcting that classification requires a native library change and new app builds. JavaScript-only updates retain that classification until native app builds include a library fix.
