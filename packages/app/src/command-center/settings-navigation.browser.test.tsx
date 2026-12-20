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
  screen.getByRole("textbox", { name: "Command Center" });

  rerender(<CommandCenter pathname="/dashboard" />);
  screen.getByRole("textbox", { name: "Command Center" });

  rerender(<CommandCenter pathname="/settings/general" />);
  expect(screen.queryByRole("textbox", { name: "Command Center" })).toBeNull();
});
