import type { AcpToolCallSnapshot } from "@getpaseo/plugin/server/acp";
import { expect, it } from "vitest";
import { mapToolCall } from "./tool-calls.js";

function map(name: string, input: AcpToolCallSnapshot["input"]) {
  return mapToolCall(
    { id: "call", title: name, name, status: "completed", locations: [], input, output: "result" },
    { sessionId: "session", mcpServerNames: ["my_server"] },
  );
}
it.each(["x_search", "x_keyword_search", "x_semantic_search", "web_search"])(
  "renders %s as a search",
  (name) => {
    expect(map(name, { query: "public" }).detail).toMatchObject({
      type: "search",
      query: "public",
    });
  },
);
it("preserves native calls and leaves incomplete updates intact", () => {
  expect(map("web_fetch", { url: "https://example.org" }).detail).toMatchObject({
    type: "fetch",
    result: "result",
  });
  expect(map("bash", { command: "pwd" }).detail).toMatchObject({ type: "shell", command: "pwd" });
  expect(map("read", { file_path: "index" }).detail).toMatchObject({
    type: "read",
    filePath: "index",
  });
  expect(map("write", { path: "index", content: "a" }).detail).toMatchObject({
    type: "write",
    content: "a",
  });
  expect(map("edit", { path: "index", old_string: "a", new_string: "" }).detail).toMatchObject({
    type: "edit",
    newString: "",
  });
  expect(map("edit", {}).detail).toBeUndefined();
  expect(map("mcp__my_server__get_item", {}).name).toBe("my_server.get_item");
  expect(map("mcp_my_server_get_item", {}).name).toBe("my_server.get_item");
});
