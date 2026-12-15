// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeSummary } from "@getpaseo/protocol/nodes";

vi.mock("@/vorton-touch", () => ({
  useVortonTouch: () => false,
}));

import {
  formatNodeSubtitle,
  formatResourceTelemetry,
  RemoteNodeTile,
} from "./attached-nodes-picker";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const onlineNode: NodeSummary = {
  nodeId: "node_m5",
  label: "M5",
  endpoint: "m5.tailnet.ts.net:9443",
  direction: "inbound",
  fingerprint: "fp_m5",
  profile: "full-user",
  auditMode: "strict",
  os: "darwin",
  arch: "arm64",
  version: "26.12.15",
  channel: "beta",
  wireVersion: 1,
  status: "online",
  capabilities: ["exec", "fs", "transfer"],
  auditHeadSeq: 1,
  draining: false,
  lastSeenAt: "2026-12-15T00:00:00Z",
  error: null,
  telemetry: {
    cpuCores: 18,
    load1: 1.42,
    load5: 1.1,
    totalMemoryMiB: 131072,
    freeMemoryMiB: 65536,
    reservedMemoryMiB: 0,
    availableMemoryMiB: 114688,
    diskFreeBytes: 597 * 1024 ** 3,
    pressure: "green",
    ladderRung: 0,
    activeJobs: 0,
    queuedJobs: 0,
  },
};

const offlineNode: NodeSummary = {
  ...onlineNode,
  nodeId: "node_studio",
  label: "Studio",
  status: "offline",
  telemetry: undefined,
};

describe("attached-nodes-picker", () => {
  it("formats RAM, disk space, and processor load cleanly for Host and remote nodes", () => {
    expect(
      formatResourceTelemetry({
        availableMemoryMiB: 59392,
        diskFreeBytes: 599 * 1024 ** 3,
        load1: 1.84,
      }),
    ).toBe("58G RAM · 599G disk · load 1.8");

    expect(formatNodeSubtitle(onlineNode)).toBe("112G RAM · 597G disk · load 1.4");
    expect(formatNodeSubtitle(offlineNode)).toBe("Offline");
  });

  it("renders a text-only Primary button and check badge, keeping Primary clicks separate from tile toggle", () => {
    const onToggle = vi.fn();
    const onMakePrimary = vi.fn();

    act(() => {
      root.render(
        <RemoteNodeTile
          node={onlineNode}
          selected
          isPrimary={false}
          onToggle={onToggle}
          onMakePrimary={onMakePrimary}
        />,
      );
    });

    const tile = container.querySelector('[data-testid="preset-node-node_m5"]');
    expect(tile).not.toBeNull();
    expect(tile?.textContent).toContain("M5");
    expect(tile?.textContent).toContain("112G RAM · 597G disk · load 1.4");
    expect(tile?.textContent).toContain("Primary");
    expect(tile?.textContent).not.toContain("Burst");
    expect(container.querySelector('[data-testid="preset-node-check-node_m5"]')).not.toBeNull();
    expect(container.querySelector("button button")).toBeNull();

    const primaryBtn = container.querySelector('[data-testid="preset-node-primary-node_m5"]');
    expect(primaryBtn).not.toBeNull();
    act(() => {
      primaryBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onMakePrimary).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();

    const tileButton = tile?.querySelector('[aria-label="M5"]');
    act(() => {
      tileButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("shows offline nodes as selected while visually disabled", () => {
    const onToggle = vi.fn();
    const onMakePrimary = vi.fn();

    act(() => {
      root.render(
        <RemoteNodeTile
          node={offlineNode}
          selected
          isPrimary={false}
          onToggle={onToggle}
          onMakePrimary={onMakePrimary}
        />,
      );
    });

    const tile = container.querySelector('[data-testid="preset-node-node_studio"]');
    expect(tile).not.toBeNull();
    expect(tile?.textContent).toContain("Studio");
    expect(tile?.textContent).toContain("Offline");
    expect(container.querySelector('[data-testid="preset-node-check-node_studio"]')).not.toBeNull();
  });

  it("offers an explicit Re-pin action when a certificate mismatches and blocks presses when disabled (B2/S-c/N5)", () => {
    const onToggle = vi.fn();
    const onMakePrimary = vi.fn();
    const onRepin = vi.fn();

    act(() => {
      root.render(
        <RemoteNodeTile
          node={onlineNode}
          selected
          isPrimary={false}
          mismatched={false}
          onToggle={onToggle}
          onMakePrimary={onMakePrimary}
          onRepin={onRepin}
        />,
      );
    });
    expect(container.querySelector('[data-testid="preset-node-repin-node_m5"]')).toBeNull();

    act(() => {
      root.render(
        <RemoteNodeTile
          node={onlineNode}
          selected
          isPrimary={false}
          mismatched
          onToggle={onToggle}
          onMakePrimary={onMakePrimary}
          onRepin={onRepin}
        />,
      );
    });

    const repinBtn = container.querySelector('[data-testid="preset-node-repin-node_m5"]');
    expect(repinBtn).not.toBeNull();
    act(() => {
      repinBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onRepin).toHaveBeenCalledWith("node_m5");
    expect(onToggle).not.toHaveBeenCalled();

    // When live toggling is disallowed (e.g. passwordless/local session), tile and Primary actions are disabled.
    act(() => {
      root.render(
        <RemoteNodeTile
          node={onlineNode}
          selected
          isPrimary={false}
          disabled
          onToggle={onToggle}
          onMakePrimary={onMakePrimary}
        />,
      );
    });
    const disabledTileBtn = container.querySelector('[aria-label="M5"]');
    const disabledPrimaryBtn = container.querySelector(
      '[data-testid="preset-node-primary-node_m5"]',
    );
    act(() => {
      disabledTileBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      disabledPrimaryBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onToggle).not.toHaveBeenCalled();
    expect(onMakePrimary).not.toHaveBeenCalled();
  });
});
