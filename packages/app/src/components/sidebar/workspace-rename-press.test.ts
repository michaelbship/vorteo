import { JSDOM } from "jsdom";
import { afterEach, expect, test, vi } from "vitest";
import { isRowRenamePress, isWorkspaceRenamePress } from "./workspace-rename-press";
vi.mock("@/constants/platform", () => ({ isWeb: true }));
afterEach(() => vi.unstubAllGlobals());
function fixture() {
  const dom = new JSDOM(
    '<button id="row"><span id="title">Title</span><button id="nested">Menu</button></button>',
  );
  vi.stubGlobal("MouseEvent", dom.window.MouseEvent);
  vi.stubGlobal("Element", dom.window.Element);
  const row = dom.window.document.createElement("div");
  row.setAttribute("role", "button");
  const title = dom.window.document.createElement("span");
  row.append(title);
  const nested = dom.window.document.createElement("button");
  row.append(nested);
  function press(
    options: { detail?: number; button?: number; nested?: boolean; touch?: boolean } = {},
  ) {
    const nativeEvent = new dom.window.MouseEvent("click", {
      detail: options.detail ?? 2,
      button: options.button ?? 0,
      bubbles: true,
    });
    if (options.touch) Object.defineProperty(nativeEvent, "pointerType", { value: "touch" });
    (options.nested ? nested : title).dispatchEvent(nativeEvent);
    return { nativeEvent, currentTarget: row };
  }
  return press;
}
test("only a primary mouse double click on the row enables rename in Vorton", () => {
  const press = fixture();
  expect(isWorkspaceRenamePress(press(), true)).toBe(true);
  expect(isWorkspaceRenamePress(press(), false)).toBe(false);
  expect(isWorkspaceRenamePress(press({ detail: 1 }), true)).toBe(false);
  expect(isWorkspaceRenamePress(press({ detail: 0 }), true)).toBe(false);
  expect(isWorkspaceRenamePress(press({ button: 2 }), true)).toBe(false);
  expect(isWorkspaceRenamePress(press({ nested: true }), true)).toBe(false);
  expect(isWorkspaceRenamePress(press({ touch: true }), true)).toBe(false);
});
test("a keyboard drag handle around the row does not block rename", () => {
  // Regression: the sidebar tree wraps web rows (no role) in a role="button" drag handle.
  const dom = new JSDOM(
    '<div role="button" tabindex="0"><div id="row"><span id="title">Title</span></div></div>',
  );
  vi.stubGlobal("MouseEvent", dom.window.MouseEvent);
  vi.stubGlobal("Element", dom.window.Element);
  const row = dom.window.document.getElementById("row");
  const nativeEvent = new dom.window.MouseEvent("dblclick", { detail: 2, bubbles: true });
  dom.window.document.getElementById("title")?.dispatchEvent(nativeEvent);
  expect(isWorkspaceRenamePress({ nativeEvent, currentTarget: row }, true)).toBe(true);
});
test("a folder sidebar line renames on double click, except on its fold arrow", () => {
  const dom = new JSDOM(
    '<div id="row"><div role="button"><span role="switch" id="fold"></span><span id="title">T</span></div></div>',
  );
  vi.stubGlobal("Element", dom.window.Element);
  const row = dom.window.document.getElementById("row") as unknown as Element;
  function press(id: string) {
    const event = new dom.window.MouseEvent("dblclick", { bubbles: true });
    dom.window.document.getElementById(id)?.dispatchEvent(event);
    return event as unknown as MouseEvent;
  }
  expect(isRowRenamePress(press("title"), row)).toBe(true);
  expect(isRowRenamePress(press("fold"), row)).toBe(false);
});
