import { expect, test } from "vitest";
import { isInterfaceBehind, servedInterfaceIdentity } from "./stale-interface";

const page = (body: string) => `<html><head>${body}</head><body></body></html>`;
const entry = (name: string) => `<script src="/_expo/static/js/web/${name}.js" defer></script>`;

test("a tab is behind only when the same kind of interface has changed", () => {
  const published = servedInterfaceIdentity(page(entry("entry-aaa")));
  const republished = servedInterfaceIdentity(page(entry("entry-bbb")));
  // A current tab also holds chunks it loaded on demand.
  const tab = {
    kind: "static",
    entries: ["/_expo/static/js/web/entry-aaa.js", "/_expo/static/js/web/editor-123.js"],
  } as const;
  expect(isInterfaceBehind(tab, published)).toBe(false);
  expect(isInterfaceBehind(tab, republished)).toBe(true);

  const live = (head: string) =>
    servedInterfaceIdentity(
      page(`<meta name="vorteo-live-revision" content="${head}"><script src="/x.bundle"></script>`),
    );
  const liveTab = { kind: "live", head: "a".repeat(40) } as const;
  expect(isInterfaceBehind(liveTab, live("a".repeat(40)))).toBe(false);
  expect(isInterfaceBehind(liveTab, live("b".repeat(40)))).toBe(true);

  // Nothing comparable: the other kind of interface, a sign-in page, an unstamped live page.
  expect(isInterfaceBehind(tab, live("b".repeat(40)))).toBe(false);
  expect(isInterfaceBehind(liveTab, republished)).toBe(false);
  expect(isInterfaceBehind(tab, servedInterfaceIdentity(page("<title>Sign in</title>")))).toBe(
    false,
  );
  expect(isInterfaceBehind(null, republished)).toBe(false);
});
