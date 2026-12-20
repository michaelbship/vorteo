export const CLIP_PLAYER_STYLE_ID = "vorteo-clip-player-styles";

/** The audio and video clip player's styles, shared with the image gallery's frame. */
export const CLIP_PLAYER_CSS = `
.v-clip-slot {
  display: block;
  max-width: 100%;
}
.v-clip {
  --clip-ink: var(--vorteo-floating-foreground, CanvasText);
  --clip-accent: var(--vorteo-floating-accent, Highlight);
  display: inline-flex;
  vertical-align: middle;
  flex-direction: column;
  box-sizing: border-box;
  width: min(100%, 390px);
  min-width: 0;
  margin: 4px 0;
  padding: 10px 12px 6px;
  border: 1px solid var(--vorteo-floating-border, GrayText);
  border-radius: 12px;
  background: var(--vorteo-floating-background, Canvas);
  color: var(--clip-ink);
  line-height: 1.3;
  text-align: left;
  font-family: inherit;
}
.v-clip-heading {
  font-size: 0.88em;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.v-clip-controls {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.v-clip button {
  font: inherit;
  cursor: pointer;
  flex: none;
  border: 0;
  padding: 0;
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  background: none;
  color: inherit;
}
.v-clip button:disabled {
  opacity: 0.55;
  cursor: wait;
}
.v-clip .v-clip-play {
  color: var(--clip-accent);
  border-radius: 50%;
  background: radial-gradient(
    circle closest-side,
    color-mix(in srgb, var(--clip-accent) 15%, transparent) 80%,
    transparent 83%
  );
}
.v-clip-track {
  position: relative;
  display: flex;
  flex: 1;
  height: 44px;
  align-items: center;
  min-width: 22px;
  border-radius: 4px;
}
.v-clip-track:has(input:focus-visible),
.v-clip button:focus-visible {
  outline: 2px solid var(--clip-accent);
  outline-offset: 1px;
}
.v-clip-track input {
  cursor: pointer;
  position: absolute;
  inset: 0;
  opacity: 0;
  width: 100%;
  height: 100%;
  margin: 0;
}
.v-clip-wave {
  width: 100%;
  height: 32px;
  fill: color-mix(in srgb, var(--clip-accent) 55%, var(--vorteo-shell-background, Canvas));
}
.v-clip-past {
  stop-color: var(--clip-accent);
}
.v-clip-future {
  stop-color: color-mix(in srgb, var(--clip-accent) 50%, var(--vorteo-shell-background, Canvas));
}
.v-clip-progress {
  width: 100%;
  height: 5px;
  accent-color: var(--clip-accent);
}
.v-clip-time {
  white-space: nowrap;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--vorteo-floating-muted, GrayText);
}
.v-clip-error {
  font-size: 12px;
  padding: 2px 0 5px;
}
.v-clip audio {
  display: none;
}
.v-clip-video {
  width: min(100%, 480px);
}
.v-clip-video video {
  width: 100%;
  max-height: 44vh;
  object-fit: contain;
  border-radius: 6px;
  background: black;
}
.v-clip-header + :is(video, .v-image-stage) {
  margin-block-start: 8px;
}
.v-clip-expanded {
  width: 100%;
  height: 100%;
  padding: 12px;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: #111;
  color: #fafafa;
}
.v-clip-expanded {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
}
.v-clip-expanded video {
  flex: 1;
  min-height: 0;
  max-height: none;
}

.v-clip-expanded:popover-open {
  display: flex;
  max-width: none;
  max-height: none;
}
.v-clip-expanded::backdrop {
  background: #111;
}
.v-clip-header {
  display: flex;
  align-items: center;
  column-gap: 8px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.v-clip-names {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.v-clip-filename {
  font:
    11px/1.3 ui-monospace,
    monospace;
  color: var(--vorteo-floating-muted, GrayText);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.v-clip .v-clip-download {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: auto;
  height: 36px;
  padding: 0 4px;
  color: var(--clip-accent);
  font-size: 12px;
}
@media (pointer: coarse) {
  .v-clip .v-clip-download {
    min-height: 44px;
  }
}

/* Keep touch controls visible at rest. Only a hover-capable pointer adds a highlight. */
@media (hover: hover) {
  .v-clip button:enabled:is(.v-clip-download, .v-clip-expand, .v-image-nav > button):hover,
  .v-clip .v-clip-track:has(input:enabled:hover) {
    background-color: color-mix(in srgb, var(--clip-accent) 18%, transparent);
    border-radius: 6px;
  }
  .v-clip .v-clip-download:enabled:hover {
    text-decoration: underline;
  }
  .v-clip .v-clip-play:enabled:hover {
    background: radial-gradient(
      circle closest-side,
      color-mix(in srgb, var(--clip-accent) 38%, transparent) 80%,
      transparent 83%
    );
  }
  .v-clip video {
    cursor: pointer;
  }
}
`;
