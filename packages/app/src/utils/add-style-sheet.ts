/**
 * Adds a stylesheet to the page once, when the web component that needs it first loads.
 * A bundled CSS import would instead become a `<link>` in the page head, which holds the
 * first paint for a component that may never appear. A module reloaded during development
 * updates its stylesheet in place, keeping the page's order of stylesheets.
 */
export function addStyleSheet(id: string, css: string): void {
  if (typeof document === "undefined" || !document.head) return;
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}
