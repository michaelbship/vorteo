import { describe, expect, test } from "vitest";
import {
  readRememberedStructure,
  rememberSidebarStructure,
  sidebarStructure,
  type SidebarStructureInput,
} from "./structure";

const NEWER = { kind: "answered", features: { threadFolders: true } } as const;
const OLDER = { kind: "answered", features: {} } as const;
const WAITING = { kind: "waiting" } as const;

function decide(input: Partial<SidebarStructureInput>) {
  return sidebarStructure({ demo: false, authority: WAITING, remembered: undefined, ...input });
}

describe("which sidebar is drawn", () => {
  test("T1: a Host that says it files threads gets the folder sidebar", () => {
    expect(decide({ authority: NEWER })).toBe("folders");
    // The Host's own answer wins over an older remembered one.
    expect(decide({ authority: NEWER, remembered: false })).toBe("folders");
  });

  test("T2: an older Host, which says nothing of it, gets today's sidebar", () => {
    expect(decide({ authority: OLDER })).toBe("today");
    expect(decide({ authority: { kind: "answered", features: undefined } })).toBe("today");
    expect(decide({ authority: { kind: "answered", features: { threadFolders: false } } })).toBe(
      "today",
    );
  });

  test("T3: before the answer arrives, a remembered yes draws the folder sidebar", () => {
    expect(decide({ authority: WAITING, remembered: true })).toBe("folders");
  });

  test("T4: before the answer arrives, with nothing remembered, neither sidebar is drawn", () => {
    expect(decide({ authority: WAITING, remembered: undefined })).toBe("loading");
  });

  test("T5: a Host that stops saying it gets today's sidebar as soon as it answers", () => {
    let memory = rememberSidebarStructure({}, "host", NEWER);
    expect(decide({ authority: WAITING, remembered: memory.host })).toBe("folders");
    expect(decide({ authority: OLDER, remembered: memory.host })).toBe("today");
    memory = rememberSidebarStructure(memory, "host", OLDER);
    expect(memory).toEqual({ host: false });
    // The next reload no longer flashes the folder sidebar while the Host is asked again.
    expect(decide({ authority: WAITING, remembered: memory.host })).toBe("today");
  });

  test("T6: the Demo draws the folder sidebar with no Host at all", () => {
    expect(decide({ demo: true, authority: { kind: "none" } })).toBe("folders");
    expect(decide({ demo: true, authority: OLDER, remembered: false })).toBe("folders");
  });

  test("T7: only the Host that keeps the sidebar is asked, so an older second daemon changes nothing", () => {
    const memory = rememberSidebarStructure({ host: true }, "older-dev-daemon", OLDER);
    expect(decide({ authority: NEWER, remembered: memory.host })).toBe("folders");
    expect(decide({ authority: WAITING, remembered: memory.host })).toBe("folders");
  });

  test("T8: a device setting or a theme has no effect", () => {
    const withSettings = {
      demo: false,
      authority: NEWER,
      remembered: undefined,
      sidebarStructure: "today",
      theme: { layout: { sidebarStructure: "today" } },
    };
    expect(sidebarStructure(withSettings)).toBe("folders");
    expect(sidebarStructure({ ...withSettings, authority: OLDER })).toBe("today");
  });

  test("an app with no Host draws today's sidebar, and a waiting Host leaves the memory alone", () => {
    expect(decide({ authority: { kind: "none" } })).toBe("today");
    const memory = { host: true };
    expect(rememberSidebarStructure(memory, "host", WAITING)).toBe(memory);
    expect(rememberSidebarStructure(memory, "host", NEWER)).toBe(memory);
  });

  test("T4: a Host that cannot be reached on the first run gets today's sidebar, never an endless loading", () => {
    const unreachable = { kind: "unreachable" } as const;
    expect(decide({ authority: unreachable, remembered: undefined })).toBe("today");
    // A Host that answered before keeps its sidebar while it cannot be reached.
    expect(decide({ authority: unreachable, remembered: true })).toBe("folders");
    expect(decide({ authority: unreachable, remembered: false })).toBe("today");
    // Not reaching the Host teaches nothing, so the memory is left alone and the retry decides.
    const memory = { host: true };
    expect(rememberSidebarStructure(memory, "host", unreachable)).toBe(memory);
    expect(decide({ authority: NEWER, remembered: undefined })).toBe("folders");
  });

  test("L6: a remembered answer that is not a yes or a no counts as nothing remembered", () => {
    const stored: unknown = JSON.parse('{"host":"false","older":false,"newer":true,"count":1}');
    expect(readRememberedStructure(stored, "host")).toBeUndefined();
    expect(readRememberedStructure(stored, "count")).toBeUndefined();
    expect(readRememberedStructure(stored, "toString")).toBeUndefined();
    expect(readRememberedStructure("true", "host")).toBeUndefined();
    expect(readRememberedStructure(stored, "older")).toBe(false);
    expect(readRememberedStructure(stored, "newer")).toBe(true);
    expect(
      decide({ authority: WAITING, remembered: readRememberedStructure(stored, "host") }),
    ).toBe("loading");
  });
});
