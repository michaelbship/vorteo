import { expect, it } from "vitest";
import { needsDocumentReload } from "./root-route-recovery";

it("reloads a stale web document immediately after an Expo chunk failure", () => {
  const failure = new Error("Loading module /_expo/static/js/web/settings-old.js failed.");
  failure.name = "AsyncRequireError";
  expect(needsDocumentReload(failure, 0)).toBe(true);
  expect(
    needsDocumentReload(new Error("Failed to load split bundle from URL: /settings.bundle"), 0),
  ).toBe(true);
});

it("tries one in-memory recovery for an unrelated error before reloading the document", () => {
  const failure = new Error("render failure");
  expect(needsDocumentReload(failure, 0)).toBe(false);
  expect(needsDocumentReload(failure, 1)).toBe(true);
});
