import { expect, it } from "vitest";
import { newButtonHandlers, type NewRequest } from "./new-button";

it.each([
  ["folder", "f1"],
  ["thread", null],
] as const)("requests a %s in %s", (kind, parentId) => {
  const requests: NewRequest[] = [];
  const handlers = newButtonHandlers({ parentId, onNew: (request) => requests.push(request) });

  handlers[kind]();
  expect(requests).toEqual([{ kind, parentId }]);
});
