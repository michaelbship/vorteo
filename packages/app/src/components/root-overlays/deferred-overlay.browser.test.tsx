import { Component, type ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { createInstance } from "i18next";
import { hasActiveOverlay } from "@/keyboard";
import { buildEffectiveBindings } from "@/keyboard/keyboard-shortcuts";
import { overlays } from "@/keyboard/internal/overlays";
import { createKeyboardPipeline } from "@/keyboard/internal/pipeline";
import { attachDomKeyboardSource } from "@/keyboard/internal/sources/dom.web";
import { getOverlayRoot } from "@/lib/overlay-root";
import { DeferredOverlay } from "./deferred-overlay";

async function createTestI18n() {
  const i18n = createInstance();
  await i18n.init({
    lng: "en",
    resources: {
      en: {
        translation: {
          common: {
            actions: { close: "Close", retry: "Retry", reload: "Reload" },
            states: { downloadFailed: "Download failed" },
          },
        },
      },
    },
  });

  return i18n;
}

it("loads on open, contains a failed chunk, and retries in the same shell", async () => {
  const i18n = await createTestI18n();

  function Dialog() {
    return <p>Loaded content</p>;
  }

  const load = vi
    .fn<() => Promise<{ default: typeof Dialog }>>()
    .mockRejectedValueOnce(new Error("chunk unavailable"))
    .mockRejectedValueOnce(new Error("chunk still unavailable"))
    .mockResolvedValue({ default: Dialog });
  const onClose = vi.fn();

  function view(open: boolean) {
    return (
      <I18nextProvider i18n={i18n}>
        <p>Workspace shell</p>
        <DeferredOverlay open={open} load={load} onClose={onClose} />
      </I18nextProvider>
    );
  }

  const { rerender } = render(view(false));
  const shell = screen.getByText("Workspace shell");
  expect(load).not.toHaveBeenCalled();

  rerender(view(true));
  await screen.findByRole("alert");
  expect(load).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("alert");
  expect(load).toHaveBeenCalledTimes(2);

  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
  rerender(view(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(load).toHaveBeenCalledTimes(2);

  rerender(view(true));
  await screen.findByText("Loaded content");
  expect(load).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Workspace shell")).toBe(shell);
});

async function loadMissingChunk(): Promise<never> {
  throw new Error("chunk unavailable");
}

it("consumes Escape on keydown before global shortcuts and paints above another overlay", async () => {
  const i18n = await createTestI18n();
  const actions: string[] = [];
  const pipeline = createKeyboardPipeline({
    getContext: () => ({ isMac: false, usesDesktopBindings: true, commandCenterOpen: false }),
    getBindings: () => buildEffectiveBindings({}),
    isCapturing: () => false,
    dispatch(match) {
      actions.push(match.action);
      return true;
    },
    overlays,
  });
  const detach = attachDomKeyboardSource({
    keyDown: pipeline.keyDown,
    keyUp() {},
    blur() {},
    commandCenterOpen: () => false,
  });
  const overlayRoot = getOverlayRoot();
  const underneath = document.createElement("div");
  underneath.style.position = "absolute";
  underneath.style.zIndex = "60";
  let removeUnderlying: (() => void) | undefined;

  function escapeKeydown() {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.activeElement?.dispatchEvent(event);
    });
    return event;
  }

  const onClose = vi.fn();
  function view(open: boolean) {
    return (
      <I18nextProvider i18n={i18n}>
        <textarea aria-label="Composer" data-testid="message-input-root" />
        <DeferredOverlay open={open} load={loadMissingChunk} onClose={onClose} />
      </I18nextProvider>
    );
  }

  const { rerender, unmount } = render(view(false));
  try {
    screen.getByRole("textbox", { name: "Composer" }).focus();
    escapeKeydown();
    expect(actions).toEqual(["agent.interrupt"]);
    actions.length = 0;

    rerender(view(true));
    await screen.findByRole("dialog", { name: "Download failed" });
    expect(hasActiveOverlay()).toBe(true);
    expect(escapeKeydown().defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(actions).toEqual([]);
    rerender(view(false));

    overlayRoot.append(underneath);
    removeUnderlying = overlays.register({
      getLayer: () => Number(underneath.style.zIndex),
      getKeys: () => [],
      onKeyDown: () => false,
    });
    rerender(view(true));
    const dialog = await screen.findByRole("dialog", { name: "Download failed" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const layer = Array.from(overlayRoot.children).find((element) => element.contains(dialog));
    if (!(layer instanceof HTMLElement)) throw new Error("The dialog is not in an overlay layer");
    expect(Number(getComputedStyle(layer).zIndex)).toBeGreaterThan(Number(underneath.style.zIndex));
  } finally {
    unmount();
    removeUnderlying?.();
    underneath.remove();
    detach();
    pipeline.dispose();
  }
});

const renderBoom = new Error("render boom");

function BrokenOverlay(): never {
  throw renderBoom;
}

const loadBrokenOverlay = () => Promise.resolve({ default: BrokenOverlay });

it("DeferredOverlay lets runtime render errors propagate instead of showing Download failed", async () => {
  const i18n = await createTestI18n();
  let caught: unknown = null;
  class Catcher extends Component<{ children: ReactNode }, { caught: boolean }> {
    state = { caught: false };
    static getDerivedStateFromError(error: unknown) {
      caught = error;
      return { caught: true };
    }
    render() {
      return this.state.caught ? <div data-testid="outer-caught">caught</div> : this.props.children;
    }
  }
  const onClose = vi.fn();
  const { unmount } = render(
    <I18nextProvider i18n={i18n}>
      <Catcher>
        <DeferredOverlay open load={loadBrokenOverlay} onClose={onClose} />
      </Catcher>
    </I18nextProvider>,
  );
  try {
    await screen.findByTestId("outer-caught");
    expect(caught).toBe(renderBoom);
    expect(screen.queryByRole("dialog", { name: "Download failed" })).toBeNull();
  } finally {
    unmount();
  }
});
