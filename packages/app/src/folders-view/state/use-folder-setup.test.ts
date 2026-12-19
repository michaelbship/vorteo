import { SidebarFolderPatchError } from "@getpaseo/protocol/sidebar-folders";
import type { TreePatch } from "@/folders-view/model/tree-wire";
import { expect, it } from "vitest";
import { commitFolderSetup, daemonsReadyForSetup } from "./use-folder-setup";

const ready: Parameters<typeof daemonsReadyForSetup>[0] = {
  structure: "folders",
  demo: false,
  hostSnapshotApplied: true,
  treeSetup: {},
  loaded: { "host-a": true, "host-b": true },
  connected: new Set(["host-a", "host-b"]),
};

it("waits for an unhydrated daemon before setting up any connected daemon", () => {
  const loaded = { ...ready.loaded, "host-b": false };
  expect(daemonsReadyForSetup({ ...ready, loaded })).toEqual([]);
});

it("does not wait for a disconnected daemon or set one up", () => {
  const loaded = { ...ready.loaded, "host-c": false };
  expect(daemonsReadyForSetup({ ...ready, loaded })).toEqual(["host-a", "host-b"]);
});

it("skips the daemons already set up for the current authority", () => {
  expect(
    daemonsReadyForSetup({
      ...ready,
      treeSetup: { "host-a": { at: "2026-01-01T00:00:00.000Z" } },
    }),
  ).toEqual(["host-b"]);
});

it("does not set up when the existing sidebar is selected", () => {
  expect(daemonsReadyForSetup({ ...ready, structure: "today" })).toEqual([]);
});

it("does not set up a demo or before the Host’s sidebar snapshot", () => {
  expect(daemonsReadyForSetup({ ...ready, demo: true })).toEqual([]);
  expect(daemonsReadyForSetup({ ...ready, hostSnapshotApplied: false })).toEqual([]);
});

it("rethrows an unexpected setup write error", () => {
  const failure = new Error("Unexpected write failure");
  expect(() =>
    commitFolderSetup({}, () => {
      throw failure;
    }),
  ).toThrow(failure);
});

it("leaves a malformed setup retryable and accepts the next successful write", () => {
  const failure = new SidebarFolderPatchError("folder", "own_parent");
  expect(
    commitFolderSetup({}, () => {
      throw failure;
    }),
  ).toBe(false);
  const commits: TreePatch[] = [];
  expect(
    commitFolderSetup({}, (patch) => {
      commits.push(patch);
    }),
  ).toBe(true);
  expect(commits).toEqual([{}]);
});
