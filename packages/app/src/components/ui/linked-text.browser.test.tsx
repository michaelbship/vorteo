import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

import { LinkedText } from "./linked-text";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(text: string) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => {
    root!.render(<LinkedText testID="linked-text">{text}</LinkedText>);
  });
}

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
  mocks.openExternalUrl.mockClear();
});

describe("LinkedText", () => {
  it("renders embedded HTTPS URLs as clickable links while leaving punctuation outside", async () => {
    mount(
      "Preview live at https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights. Pick one.",
    );

    const link = page.getByRole("link", {
      name: "https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights",
    });
    await expect.element(link).toBeVisible();
    expect(link.element().getAttribute("href")).toBe(
      "https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights",
    );

    await link.click();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://previews.example.test:32799/vehicle-lab.html?vehicle=jet-headlights",
    );
  });

  it("renders inline Markdown links and leaves non-HTTP schemes unlinked", async () => {
    mount("Compare [Vehicle Lab](https://example.com/lab) and ignore javascript:alert(1).");

    const link = page.getByRole("link", { name: "Vehicle Lab" });
    await expect.element(link).toBeVisible();
    await link.click();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://example.com/lab");
    expect(container?.querySelectorAll("a")).toHaveLength(1);
  });
});
