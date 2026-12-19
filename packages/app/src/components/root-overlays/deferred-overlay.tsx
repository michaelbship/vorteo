import {
  Component,
  lazy,
  Suspense,
  useMemo,
  type ComponentType,
  type LazyExoticComponent,
} from "react";
import { createPortal } from "react-dom";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { isWeb } from "@/constants/platform";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { useOverlayRegistration } from "@/keyboard";
import { getOverlayRoot, useGlobalOverlayLayer } from "@/lib/overlay-root";

interface DeferredOverlayProps {
  open: boolean;
  load: () => Promise<{ default: ComponentType }>;
  onClose: () => void;
}

interface DeferredOverlayState {
  Overlay: LazyExoticComponent<ComponentType> | null;
  failed: boolean;
}

export class DeferredOverlay extends Component<DeferredOverlayProps, DeferredOverlayState> {
  state: DeferredOverlayState = { Overlay: null, failed: false };

  static getDerivedStateFromProps(
    { open, load }: DeferredOverlayProps,
    { Overlay, failed }: DeferredOverlayState,
  ): DeferredOverlayState | null {
    if (!open && failed) return { Overlay: null, failed: false };
    if (open && !Overlay) return { Overlay: lazy(load), failed: false };
    return null;
  }

  static getDerivedStateFromError(): Pick<DeferredOverlayState, "failed"> {
    return { failed: true };
  }

  private retry = () => {
    // React caches rejections on the lazy component. Retrying requires a new one.
    this.setState({ Overlay: lazy(this.props.load), failed: false });
  };

  render() {
    const { Overlay, failed } = this.state;
    const { open, onClose } = this.props;

    if (failed) {
      return open ? <OverlayLoadError onClose={onClose} onRetry={this.retry} /> : null;
    }

    // Keep loaded hosts mounted so they handle close animations and restore focus.
    return Overlay ? (
      <Suspense fallback={null}>
        <Overlay />
      </Suspense>
    ) : null;
  }
}

function reloadPage() {
  if (isWeb) window.location.reload();
}

function OverlayLoadError({ onClose, onRetry }: { onClose: () => void; onRetry: () => void }) {
  const { t } = useTranslation();
  const portalOnWeb = isWeb && typeof document !== "undefined";
  const modalLayer = useGlobalOverlayLayer("modal", portalOnWeb);
  const dialogRef = useOverlayRegistration({
    keys: ["Escape"],
    active: portalOnWeb,
    layer: modalLayer,
    onKeyDown(event) {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return true;
    },
  });
  const webLayerStyle = useMemo(() => [styles.webLayer, { zIndex: modalLayer }], [modalLayer]);
  const dialog = (
    <View style={styles.backdrop}>
      <View
        ref={dialogRef}
        role="dialog"
        aria-modal
        accessibilityLabel={t("common.states.downloadFailed")}
        tabIndex={-1}
        style={styles.dialog}
      >
        <Text accessibilityRole="alert" style={styles.message}>
          {t("common.states.downloadFailed")}
        </Text>
        <View style={styles.actions}>
          <Button onPress={onClose}>{t("common.actions.close")}</Button>
          <Button onPress={reloadPage}>{t("common.actions.reload")}</Button>
          <Button onPress={onRetry}>{t("common.actions.retry")}</Button>
        </View>
      </View>
    </View>
  );
  if (portalOnWeb) {
    return createPortal(<View style={webLayerStyle}>{dialog}</View>, getOverlayRoot());
  }
  return (
    <Modal visible transparent onRequestClose={onClose}>
      {dialog}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  webLayer: { ...StyleSheet.absoluteFill, pointerEvents: "auto" },
  backdrop: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  dialog: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[4],
    gap: theme.spacing[4],
  },
  message: { color: theme.colors.foreground },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
