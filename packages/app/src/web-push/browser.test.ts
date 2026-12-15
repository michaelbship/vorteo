import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { WEB_PUSH_WORKER_URL } from "./browser";

// Publication refuses new bytes at an existing URL, and browsers keep the worker they have
// until its URL changes, so an edited worker must be renamed to reach anyone.
test("the push worker's file name is the hash of its bytes", () => {
  const bytes = readFileSync(join(__dirname, "../../public", WEB_PUSH_WORKER_URL));
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  expect(WEB_PUSH_WORKER_URL).toBe(`/push-worker-${hash}.js`);
});
