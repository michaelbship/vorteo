import { createContext, useContext } from "react";
import type { ComposerInputMode } from "@/composer/input-mode";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useLayoutSetting } from "@/layout-settings/use-layout-setting";
import {
  isPhoneCapsuleLayout,
  matchesPhoneThread,
  resolvePhoneComposerRow,
  resolvePhoneThreadCardRoute,
} from "./model";

/**
 * A capsule applies only at compact widths, including in a narrow desktop window.
 */
export function usePhoneLayout(): boolean {
  const compact = useIsCompactFormFactor();
  const setting = useLayoutSetting("composer");
  return isPhoneCapsuleLayout({ compact, setting });
}

export function usePhoneComposerCapsule(mode: ComposerInputMode, fullscreen: boolean): boolean {
  const phone = usePhoneLayout();
  return phone && mode === "chat" && !fullscreen;
}

/**
 * The composer row as the phone layout draws it. `enabled` is the composer's own phone-row test,
 * so every other composer keeps its fixed actions.
 */
export function usePhoneComposerRow(input: {
  enabled: boolean;
  fullscreen: boolean;
  hasSendableContent: boolean;
  allowEmptySubmit: boolean;
  canQueue: boolean;
  isSubmitLoading: boolean;
}): { showQueue: boolean; showSend: boolean; floating: boolean } {
  const row = resolvePhoneComposerRow({
    phone: input.enabled,
    fullscreen: input.fullscreen,
    hasSubmission: input.hasSendableContent || input.allowEmptySubmit,
    canQueue: input.canQueue,
    isSubmitLoading: input.isSubmitLoading,
  });
  // The phone composer floats as one capsule that holds the thread row, the draft and the actions.
  return { ...row, floating: input.enabled && !input.fullscreen };
}

export interface PhoneThreadSheet {
  /** The thread whose cards the sheet shows. */
  serverId: string;
  agentId: string;
  open: () => void;
  hostName: string | null;
}

const PhoneThreadSheetContext = createContext<PhoneThreadSheet | null>(null);

/** The workspace offers its thread cards sheet to the composer. */
export const PhoneThreadSheetProvider = PhoneThreadSheetContext.Provider;

export function usePhoneThreadSheetFor(address: {
  serverId: string;
  agentId: string;
}): PhoneThreadSheet | null {
  const sheet = useContext(PhoneThreadSheetContext);
  return matchesPhoneThread(address, sheet) ? sheet : null;
}

export function usePhoneThreadCardRoute(
  thread: { serverId: string; agentId: string },
  hasComposer: boolean,
) {
  return resolvePhoneThreadCardRoute({
    thread,
    hasComposer,
    sheet: useContext(PhoneThreadSheetContext),
  });
}
