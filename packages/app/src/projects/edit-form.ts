import type { ProjectColor, ProjectIconSource } from "@getpaseo/protocol/messages";
import { isKnownProjectBadgePaintName, type ProjectBadgePaintName } from "@/styles/project-colors";

/**
 * What the user asked the icon to become. A URL is client-side only: the caller
 * acquires its bytes and submits the same upload payload a picked file produces.
 */
export type ProjectIconIntent = ProjectIconSource | { type: "url"; url: string };

/** The RPCs one submit has to issue. A null field is a field the user left alone. */
export interface ProjectEditSubmission {
  rename: { customName: string | null } | null;
  icon: ProjectIconIntent | null;
  color: { color: string | null } | null;
}

export interface ProjectEditFormError {
  /** Which field the failure belongs under. */
  scope: "name" | "icon" | "color";
  message: string;
}

export interface ProjectEditFormState {
  name: string;
  /** The image the icon tile renders, null for the derived letter fallback. */
  previewDataUri: string | null;
  /** Explicit swatch preview while editing, null to show the project's current/automatic colour. */
  previewColorName: ProjectBadgePaintName | null;
  /** Currently selected colour token (`null` means Automatic). */
  selectedColor: ProjectBadgePaintName | null;
  /** True when the resulting colour is automatic (no manual override). */
  isAutomaticColor: boolean;
  pickedFileName: string | null;
  /** False once the resulting icon is the automatic one — the reset has nothing to do. */
  canUseAutomatic: boolean;
  canSubmit: boolean;
  error: ProjectEditFormError | null;
  /** Bumped only when the model clears the URL box on the user's behalf. */
  urlResetKey: number;
  submission: ProjectEditSubmission;
}

export interface ProjectEditFormModel {
  getState: () => ProjectEditFormState;
  subscribe: (listener: () => void) => () => void;
  setName: (name: string) => void;
  setColor: (color: ProjectBadgePaintName | null) => void;
  useAutomaticColor: () => void;
  setImageUrl: (url: string) => void;
  setPickedImage: (image: { fileName: string; mimeType: string; data: string }) => void;
  useAutomaticIcon: () => void;
  setError: (error: ProjectEditFormError | null) => void;
}

export interface ProjectEditFormSnapshot {
  /** The name on screen today, custom or derived. Seeds the input's placeholder. */
  projectName: string;
  /** The override in effect, null while the project uses its derived name. */
  projectCustomName: string | null;
  hasCustomIcon: boolean;
  /** The icon the project renders today, custom or derived. */
  currentIconDataUri: string | null;
  /** Persisted colour on the daemon, if the host supports projectColors. */
  currentColor?: ProjectColor | null;
}

type IconChoice = "unchanged" | "automatic" | "upload" | "url";
type ColorChoice = "unchanged" | "automatic" | "manual";

interface PickedImage {
  fileName: string;
  mimeType: string;
  data: string;
}

function initialChosenColor(
  currentColor: ProjectColor | null | undefined,
): ProjectBadgePaintName | null {
  if (!currentColor?.chosen) return null;
  return isKnownProjectBadgePaintName(currentColor.name) ? currentColor.name : null;
}

export function openProjectEditForm(snapshot: ProjectEditFormSnapshot): ProjectEditFormModel {
  let name = snapshot.projectCustomName ?? "";
  let urlText = "";
  let picked: PickedImage | null = null;
  let iconChoice: IconChoice = "unchanged";
  const initialColor = initialChosenColor(snapshot.currentColor);
  let colorChoice: ColorChoice = "unchanged";
  let manualColor: ProjectBadgePaintName | null = initialColor;
  let error: ProjectEditFormError | null = null;
  let urlResetKey = 0;
  const listeners = new Set<() => void>();

  function deriveRename(): ProjectEditSubmission["rename"] {
    const trimmed = name.trim();
    const customName = trimmed.length === 0 ? null : trimmed;
    return customName === snapshot.projectCustomName ? null : { customName };
  }

  function deriveIcon(): ProjectIconIntent | null {
    if (iconChoice === "automatic") {
      return snapshot.hasCustomIcon ? { type: "automatic" } : null;
    }
    if (iconChoice === "upload" && picked) {
      return { type: "upload", data: picked.data };
    }
    if (iconChoice === "url") {
      const url = urlText.trim();
      return url.length === 0 ? null : { type: "url", url };
    }
    return null;
  }

  function deriveColor(): ProjectEditSubmission["color"] {
    if (colorChoice === "automatic") {
      return snapshot.currentColor?.chosen ? { color: null } : null;
    }
    if (colorChoice === "manual" && manualColor) {
      if (snapshot.currentColor?.chosen && snapshot.currentColor.name === manualColor) {
        return null;
      }
      return { color: manualColor };
    }
    return null;
  }

  function derivePreview(): string | null {
    // Dropping a custom icon leaves the daemon to re-derive one, so the tile
    // falls back to the letter rather than claiming to know the result.
    if (iconChoice === "automatic") return null;
    if (iconChoice === "upload" && picked) {
      return `data:${picked.mimeType};base64,${picked.data}`;
    }
    return snapshot.currentIconDataUri;
  }

  function deriveSelectedColor(): ProjectBadgePaintName | null {
    if (colorChoice === "automatic") return null;
    if (colorChoice === "manual") return manualColor;
    return initialColor;
  }

  function deriveState(): ProjectEditFormState {
    const submission = {
      rename: deriveRename(),
      icon: deriveIcon(),
      color: deriveColor(),
    };
    const willBeCustom = submission.icon
      ? submission.icon.type !== "automatic"
      : snapshot.hasCustomIcon;
    const selectedColor = deriveSelectedColor();
    return {
      name,
      previewDataUri: derivePreview(),
      previewColorName: colorChoice === "manual" ? manualColor : null,
      selectedColor,
      isAutomaticColor: selectedColor === null,
      pickedFileName: iconChoice === "upload" ? (picked?.fileName ?? null) : null,
      canUseAutomatic: willBeCustom,
      canSubmit: Boolean(submission.rename || submission.icon || submission.color),
      error,
      urlResetKey,
      submission,
    };
  }

  let state = deriveState();

  function publish(): void {
    state = deriveState();
    for (const listener of listeners) listener();
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setName: (nextName) => {
      name = nextName;
      error = null;
      publish();
    },
    setColor: (nextColor) => {
      if (nextColor === null) {
        manualColor = null;
        colorChoice = snapshot.currentColor?.chosen ? "automatic" : "unchanged";
      } else {
        manualColor = nextColor;
        colorChoice = "manual";
      }
      error = null;
      publish();
    },
    useAutomaticColor: () => {
      manualColor = null;
      colorChoice = snapshot.currentColor?.chosen ? "automatic" : "unchanged";
      error = null;
      publish();
    },
    setImageUrl: (url) => {
      urlText = url;
      // Emptying the box withdraws the URL without discarding an earlier pick.
      if (url.trim().length > 0) {
        iconChoice = "url";
      } else {
        iconChoice = picked ? "upload" : "unchanged";
      }
      error = null;
      publish();
    },
    setPickedImage: (image) => {
      picked = image;
      iconChoice = "upload";
      error = null;
      publish();
    },
    useAutomaticIcon: () => {
      picked = null;
      urlText = "";
      urlResetKey += 1;
      iconChoice = snapshot.hasCustomIcon ? "automatic" : "unchanged";
      error = null;
      publish();
    },
    setError: (nextError) => {
      error = nextError;
      publish();
    },
  };
}
