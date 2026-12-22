import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Text, type View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ActionFooter, ActionFooterLeading } from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import type { RewindChoice } from "./rewind-mode";

const openingFocus = { dialogInitialFocus: "true" };

// Stop Enter before Pressable handles it. Space still activates the focused button.
const confirmKeys = isWeb
  ? {
      onKeyDownCapture(event: KeyboardEvent) {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
      },
    }
  : undefined;

export function RewindConfirmation({
  choice,
  triggerRef,
  cancel,
  confirm,
}: {
  choice: RewindChoice;
  triggerRef: RefObject<View | null>;
  cancel: () => void;
  confirm: () => void;
}) {
  const { t } = useTranslation();
  const { mode, later } = choice;
  const compact = useIsCompactFormFactor();
  const [closing, setClosing] = useState(false);
  const deferClose = isWeb && (compact || closing);
  const closeRequested = useRef(false);
  const cancelRef = useRef<View>(null);
  const close = useCallback(() => {
    if (!deferClose) return cancel();
    closeRequested.current = true;
    setClosing(true);
  }, [cancel, deferClose]);
  // The sheet portal still owns the focused button during its exit animation.
  // Restore only if focus hasn't moved to another surface in the meantime.
  const finishClose = useCallback(() => {
    // Teardown after confirming or switching threads isn't a cancellation.
    if (!closeRequested.current) return;
    closeRequested.current = false;
    const button = cancelRef.current;
    const dialog = button instanceof HTMLElement ? button.closest('[role="dialog"]') : null;
    if (document.activeElement === document.body || dialog?.contains(document.activeElement)) {
      triggerRef.current?.focus();
    }
    cancel();
  }, [cancel, triggerRef]);

  const details = [];
  if (mode !== "files") {
    if (later === null) details.push(t("rewind.removeTail"));
    else if (later === 0) details.push(t("rewind.removeOne"));
    else if (later === 1) details.push(t("rewind.removePair"));
    else details.push(t("rewind.removeLater", { number: later }));
  }
  if (mode !== "conversation") details.push(t("rewind.restoreFiles"));
  details.push(t("rewind.confirmWarning"));
  const header = useMemo(() => ({ title: t(`rewind.confirm.${mode}`) }), [mode, t]);
  const footer = useMemo(
    () => (
      <ActionFooter>
        <ActionFooterLeading>
          <Button
            ref={cancelRef}
            variant="outline"
            dataSet={openingFocus}
            onPress={close}
            testID="rewind-cancel"
          >
            {t("common.actions.cancel")}
          </Button>
        </ActionFooterLeading>
        <Button
          {...confirmKeys}
          disabled={closing}
          variant="destructive"
          onPress={confirm}
          testID="rewind-confirm"
        >
          {t("rewind.submit")}
        </Button>
      </ActionFooter>
    ),
    [close, closing, confirm, t],
  );
  return (
    <AdaptiveModalSheet
      visible={!closing}
      restoreFocusRef={deferClose ? null : triggerRef}
      onClose={close}
      onDismiss={deferClose ? finishClose : undefined}
      header={header}
      desktopMaxWidth={440}
      footer={footer}
    >
      <Text style={styles.body}>{details.join(" ")}</Text>
    </AdaptiveModalSheet>
  );
}
const styles = StyleSheet.create((theme) => ({
  body: { fontSize: theme.fontSize.base, color: theme.colors.foreground, lineHeight: 22 },
}));
