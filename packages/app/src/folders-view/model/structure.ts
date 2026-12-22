/** Which sidebar a device draws. `loading` draws neither, so nothing flashes from one to the other. */
export type SidebarStructure = "folders" | "today" | "loading";

/**
 * What the Host that keeps the sidebar has said about itself in this session.
 * - `none`: the app has no Host to ask.
 * - `waiting`: a known Host whose server info has not arrived, and no attempt has failed yet.
 * - `unreachable`: the attempt to reach that Host failed. The caller keeps retrying.
 * - `answered`: its server info arrived.
 */
export type SidebarAuthorityAnswer =
  | { kind: "none" }
  | { kind: "waiting" }
  | { kind: "unreachable" }
  | { kind: "answered"; features: { threadFolders?: boolean } | null | undefined };

/**
 * The last answer each Host gave, by server id. A cache of the Host's own answer, kept on the
 * device so a reload draws the right sidebar before the Host has answered. It is not a setting:
 * nothing but a Host's answer writes it.
 */
export type SidebarStructureMemory = Readonly<Record<string, boolean>>;

/**
 * One Host's remembered answer out of whatever the device stored. Only a stored `true` or `false`
 * under the Host's own id is an answer; a missing entry or any other value is nothing remembered.
 */
export function readRememberedStructure(stored: unknown, serverId: string): boolean | undefined {
  if (typeof stored !== "object" || stored === null || !Object.hasOwn(stored, serverId)) {
    return undefined;
  }
  const answer: unknown = Reflect.get(stored, serverId);
  return typeof answer === "boolean" ? answer : undefined;
}

export interface SidebarStructureInput {
  /** The Demo has no Host and draws the folder sidebar from made-up data. */
  demo: boolean;
  authority: SidebarAuthorityAnswer;
  /** The authority's remembered answer, read with `readRememberedStructure`. */
  remembered: boolean | undefined;
}

/**
 * The one place that decides which sidebar is drawn. It is a check of what the Host can do,
 * never a setting: no device preference and no theme is read here or anywhere else.
 */
export function sidebarStructure(input: SidebarStructureInput): SidebarStructure {
  if (input.demo) return "folders";
  const { authority } = input;
  if (authority.kind === "answered") {
    return authority.features?.threadFolders === true ? "folders" : "today";
  }
  // Today's sidebar has its own states for an app with no Host.
  if (authority.kind === "none") return "today";
  // Only a stored yes or no counts; anything else a device's storage holds is nothing remembered.
  if (input.remembered === true) return "folders";
  if (input.remembered === false) return "today";
  // Never asked and cannot be reached: today's sidebar draws what the device has cached, as it
  // always did. Loading is only for a Host that may still answer, so it always ends.
  return authority.kind === "unreachable" ? "today" : "loading";
}

/** The memory after a Host's answer. A Host that has not answered, or cannot be reached, leaves it as it was. */
export function rememberSidebarStructure(
  memory: SidebarStructureMemory,
  serverId: string,
  authority: SidebarAuthorityAnswer,
): SidebarStructureMemory {
  if (authority.kind !== "answered") return memory;
  const answer = authority.features?.threadFolders === true;
  return memory[serverId] === answer ? memory : { ...memory, [serverId]: answer };
}
