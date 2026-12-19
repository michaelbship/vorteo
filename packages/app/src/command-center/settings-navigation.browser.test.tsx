import { render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { useCloseCommandCenterOnSettingsNavigation } from "./settings-navigation";

it("keeps the first open in Settings and closes on subsequent navigation into Settings", () => {
  function CommandCenter({ pathname }: { pathname: string }) {
    const [commandCenterOpen, setCommandCenterOpen] = useState(true);
    useCloseCommandCenterOnSettingsNavigation(pathname, () => setCommandCenterOpen(false));
    return commandCenterOpen ? <input aria-label="Command Center" /> : null;
  }

  const { rerender } = render(<CommandCenter pathname="/settings" />);
  expect(screen.getByRole("textbox", { name: "Command Center" })).toBeTruthy();

  rerender(<CommandCenter pathname="/dashboard" />);
  expect(screen.getByRole("textbox", { name: "Command Center" })).toBeTruthy();

  rerender(<CommandCenter pathname="/settings/general" />);
  expect(screen.queryByRole("textbox", { name: "Command Center" })).toBeNull();
});
