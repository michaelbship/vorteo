/** The Markdown image gallery's styles, layered over the clip player's frame. */
export const IMAGE_GALLERY_CSS = `
.v-clip.v-image-gallery {
  width: min(100%, 44rem);
  max-width: 100%;
  white-space: normal;
}
.v-image-stage {
  display: flex;
  overflow: hidden;
  border-radius: 6px;
  background: var(--vorteo-floating-background);
}
.v-image-gallery .v-image-expand {
  width: 100%;
  height: auto;
  min-height: 5rem;
  position: relative;
  cursor: zoom-in;
}
.v-image-expand img {
  display: block;
  width: 100%;
  max-height: min(65vh, 36rem);
  object-fit: contain;
}
.v-image-zoom {
  position: absolute;
  bottom: 7px;
  right: 7px;
  color: white;
  background: #191919b8;
  border-radius: 5px;
  padding: 2px 7px;
  font: 21px/1.3 system-ui;
}
.v-image-nav,
.v-image-thumbs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.v-image-nav > button {
  font-size: 25px;
}
.v-image-thumbs {
  flex: 1;
  overflow-x: auto;
  padding: 3px;
}
.v-image-thumbs button {
  border-radius: 4px;
  overflow: hidden;
}
.v-image-thumbs button[aria-pressed="true"] {
  outline: 2px solid var(--clip-accent);
}
.v-image-thumbs img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.v-image-count,
.v-image-caption {
  font-size: 0.8em;
}

@media (hover: hover) {
  .v-image-expand:enabled:hover .v-image-zoom {
    color: var(--clip-accent);
    background: #191919;
  }
  .v-image-thumbs button:enabled:hover {
    box-shadow: 0 0 0 2px var(--clip-ink);
  }
}
`;
