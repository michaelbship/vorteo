import {
  Component,
  lazy,
  Suspense,
  useMemo,
  type ComponentType,
  type ErrorInfo,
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

/** An overlay's code failed to download, distinct from an error the loaded overlay throws. */
export class OverlayDownloadError extends Error {
  constructor(cause: unknown) {
    super("The overlay's code failed to download", { cause });
    this.name = "OverlayDownloadError";
  }
}

function createLazyOverlay(
  load: () => Promise<{ default: ComponentType }>,
): LazyExoticComponent<ComponentType> {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      throw new OverlayDownloadError(error);
    }
  });
}

interface DeferredOverlayProps {
  open: boolean;
  load: () => Promise<{ default: ComponentType }>;
  onClose: () => void;
}

interface DeferredOverlayState {
  Overlay: LazyExoticComponent<ComponentType> | null;
  error: unknown;
}

export class DeferredOverlay extends Component<DeferredOverlayProps, DeferredOverlayState> {
  state: DeferredOverlayState = { Overlay: null, error: null };

  static getDerivedStateFromProps(
    { open, load }: DeferredOverlayProps,
    { Overlay, error }: DeferredOverlayState,
  ): DeferredOverlayState | null {
    if (!open && error instanceof OverlayDownloadError) return { Overlay: null, error: null };
    if (open && !Overlay) return { Overlay: createLazyOverlay(load), error: null };
    return null;
  }

  static getDerivedStateFromError(error: unknown): Pick<DeferredOverlayState, "error"> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (error instanceof OverlayDownloadError) {
      console.warn("[Overlays] Overlay code failed to download", error.cause, info.componentStack);
    }
  }

  private retry = () => {
    // React caches rejections on the lazy component. Retrying requires a new one.
    this.setState({ Overlay: createLazyOverlay(this.props.load), error: null });
  };

  render() {
    const { Overlay, error } = this.state;
    const { open, onClose } = this.props;

    if (error !== null) {
      // Only download failures belong here; render bugs in loaded overlays go to RootErrorBoundary.
      if (!(error instanceof OverlayDownloadError)) throw error;
      return open ? <OverlayLoadError onClose={onClose} onRetry={this.retry} /> : null;
    }

    // Keep loaded hosts mounted so they handle close animations and restore focus.
    return Overlay ? <OverlaySuspense Overlay={Overlay} open={open} onClose={onClose} /> : null;
  }
}

function OverlaySuspense({
  Overlay,
  open,
  onClose,
}: {
  Overlay: LazyExoticComponent<ComponentType>;
  open: boolean;
  onClose: () => void;
}) {
  const fallback = useMemo(
    () => (open ? <PendingOverlayEscape onClose={onClose} /> : null),
    [open, onClose],
  );
  return (
    <Suspense fallback={fallback}>
      <Overlay />
    </Suspense>
  );
}

function PendingOverlayEscape({ onClose }: { onClose: () => void }) {
  const portalOnWeb = isWeb && typeof document !== "undefined";
  const modalLayer = useGlobalOverlayLayer("modal", portalOnWeb);
  useOverlayRegistration({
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
  return null;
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
