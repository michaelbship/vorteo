/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ExpandableBadge } from "./message";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ExpandableBadge", () => {
  it("renders open-file as a sibling button instead of nesting buttons", async () => {
    await i18n.changeLanguage("en");
    const onToggle = vi.fn();
    const onOpenFile = vi.fn();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const view = render(
      <ExpandableBadge
        label="Read"
        secondaryLabel="packages/app/src/utils/os-notifications.ts"
        isExpanded={false}
        onToggle={onToggle}
        onOpenFile={onOpenFile}
        testID="tool-call-badge"
      />,
    );

    const openFileButton = screen.getByTestId("tool-call-open-file");
    expect(openFileButton.parentElement?.closest("button")).toBeNull();
    expect(view.container.querySelector("button button")).toBeNull();

    fireEvent.click(openFileButton);
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Read"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
