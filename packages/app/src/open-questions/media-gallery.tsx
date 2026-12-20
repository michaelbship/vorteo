import {
  questionOptions,
  type AgentQuestion,
  type QuestionMediaItem,
  type QuestionOption,
} from "@getpaseo/protocol/agent-questions";
import { Check, ChevronLeft, ChevronRight, Grid2X2, Image as ImageIcon } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Image, Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ClipPlayer } from "@/components/clip-player";
import { TaskCardIcon } from "@/agent-stream/task-card-icon";
import { AdaptiveModalSheet, FULL_SHEET_SNAP_POINTS } from "@/components/adaptive-modal-sheet";
import type { ContextBridge } from "@/components/ui/isolated-bottom-sheet-modal";
import { ArtifactLinkContext, useArtifactLinkOpener } from "@/previews/artifact-link-context";
import { Button } from "@/components/ui/button";
import { LinkedText } from "@/components/ui/linked-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView } from "@/components/ui/scroll-view";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";
import { hoverStyle } from "@/styles/hover";
import type { Theme } from "@/styles/theme";
import { useVortonTouch } from "@/vorton-touch";
import { optionButtonLabel } from "./model";

const MODAL_ICON = <TaskCardIcon kind="question" />;
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedChevronLeft = withUnistyles(ChevronLeft);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedGrid = withUnistyles(Grid2X2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const fgIcon = (theme: Theme) => ({ color: theme.colors.foreground });

export interface QuestionGallerySlide {
  key: string;
  mediaId: string;
  mimeType?: string;
  optionId: string;
  optionLabel: string;
  optionDescription?: string;
  caption?: string;
  indexInOption: number;
  optionTotal: number;
}

export function questionMediaUrl(httpBase: string, mediaId: string): string {
  return new URL(
    `/api/previews/question-media/${encodeURIComponent(mediaId)}`,
    httpBase,
  ).toString();
}

/** Collect every frozen image attached across a question's choices, in option order. */
export function collectQuestionGallerySlides(question: AgentQuestion): QuestionGallerySlide[] {
  const options = questionOptions(question.input);
  const slides: QuestionGallerySlide[] = [];
  for (const option of options) {
    const items = optionFrozenMedia(option);
    items.forEach((item, index) => {
      slides.push({
        key: `${option.id}:${item.id}:${index}`,
        mediaId: item.id,
        mimeType: item.mimeType,
        optionId: option.id,
        optionLabel: optionButtonLabel(option),
        optionDescription: option.description,
        caption: item.caption,
        indexInOption: index,
        optionTotal: items.length,
      });
    });
  }
  return slides;
}

export function optionFrozenMedia(
  option: QuestionOption,
): Array<QuestionMediaItem & { id: string }> {
  return (option.media ?? []).filter(
    (item): item is QuestionMediaItem & { id: string } =>
      typeof item.id === "string" && item.id.length > 0,
  );
}

/**
 * Compact fixed-size thumbnail tile rendered to the right of a question option button.
 * Fixed dimensions prevent layout shift while images load lazily in the conversation stream.
 */
export function OptionMediaTile({
  option,
  httpBase,
  onOpen,
  testID,
}: {
  option: QuestionOption;
  httpBase: string | null;
  onOpen: (optionId: string) => void;
  testID?: string;
}) {
  const media = useMemo(() => optionFrozenMedia(option), [option]);
  const first = media[0];
  const source = useMemo(
    () => (first && httpBase ? { uri: questionMediaUrl(httpBase, first.id) } : null),
    [first, httpBase],
  );
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation?.();
      onOpen(option.id);
    },
    [onOpen, option.id],
  );
  if (!first) return null;
  const playable = media.filter((item) => /^(audio|video)\//.test(item.mimeType ?? ""));
  if (httpBase && playable.length === media.length)
    return (
      <View style={styles.clipColumn}>
        {playable.map((item) => (
          <ClipPlayer
            key={item.id}
            uri={questionMediaUrl(httpBase, item.id)}
            mime={item.mimeType!}
            label={item.caption || option.label}
          />
        ))}
      </View>
    );
  const extraCount = media.length - 1;
  return (
    <PressHighlight
      onPress={handlePress}
      style={styles.tile}
      accessibilityRole="button"
      accessibilityLabel={
        extraCount > 0
          ? `Preview ${option.label} (${media.length} images)`
          : `Preview ${option.label}`
      }
      testID={testID}
    >
      {source ? (
        <Image
          source={source}
          style={styles.tileImage}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={styles.tilePlaceholder}>
          <ThemedImageIcon size={18} uniProps={mutedIcon} />
        </View>
      )}
      {extraCount > 0 ? (
        <View style={styles.plusBadge} pointerEvents="none">
          <Text style={styles.plusBadgeText}>{`+${extraCount}`}</Text>
        </View>
      ) : null}
    </PressHighlight>
  );
}

function selectActionLabel(isMulti: boolean, selected: boolean, label: string): string {
  if (!isMulti) return `Select ${label}`;
  return selected ? `Selected: ${label}` : `Include ${label}`;
}

function GalleryGridTile({
  slide,
  idx,
  active,
  httpBase,
  onChooseSlide,
}: {
  slide: QuestionGallerySlide;
  idx: number;
  active: boolean;
  httpBase: string | null;
  onChooseSlide: (idx: number) => void;
}) {
  const source = useMemo(
    () => (httpBase ? { uri: questionMediaUrl(httpBase, slide.mediaId) } : null),
    [httpBase, slide.mediaId],
  );
  const press = useCallback(() => onChooseSlide(idx), [idx, onChooseSlide]);
  return (
    <PressHighlight
      onPress={press}
      style={[styles.gridTile, active && styles.gridTileActive]}
      accessibilityRole="button"
      accessibilityLabel={`${slide.optionLabel}${slide.caption ? `, ${slide.caption}` : ""}`}
    >
      {source ? (
        <Image
          source={source}
          style={styles.gridTileImage}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={styles.tilePlaceholder}>
          <ThemedImageIcon size={24} uniProps={mutedIcon} />
        </View>
      )}
      <View style={styles.gridTileCaption}>
        <Text style={styles.gridTileOption} numberOfLines={1}>
          {slide.optionLabel}
        </Text>
        {slide.caption ? (
          <Text style={styles.gridTileSub} numberOfLines={1}>
            {slide.caption}
          </Text>
        ) : null}
      </View>
    </PressHighlight>
  );
}

function GalleryStripTile({
  slide,
  idx,
  active,
  httpBase,
  onChooseSlide,
}: {
  slide: QuestionGallerySlide;
  idx: number;
  active: boolean;
  httpBase: string | null;
  onChooseSlide: (idx: number) => void;
}) {
  const source = useMemo(
    () => (httpBase ? { uri: questionMediaUrl(httpBase, slide.mediaId) } : null),
    [httpBase, slide.mediaId],
  );
  const press = useCallback(() => onChooseSlide(idx), [idx, onChooseSlide]);
  return (
    <PressHighlight
      onPress={press}
      style={[styles.stripTile, active && styles.stripTileActive]}
      accessibilityRole="button"
      accessibilityLabel={`Show ${slide.optionLabel}${slide.caption ? ` ${slide.caption}` : ""}`}
      testID={`question-gallery-thumb-${idx}`}
    >
      {source ? (
        <Image
          source={source}
          style={styles.stripImage}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={styles.tilePlaceholder}>
          <ThemedImageIcon size={16} uniProps={mutedIcon} />
        </View>
      )}
      <View style={styles.stripLabel} pointerEvents="none">
        <Text style={styles.stripLabelText} numberOfLines={1}>
          {slide.optionLabel}
        </Text>
      </View>
    </PressHighlight>
  );
}

function GalleryStage({
  current,
  httpBase,
  canNavigate,
  onPrev,
  onNext,
}: {
  current: QuestionGallerySlide;
  httpBase: string | null;
  canNavigate: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const source = useMemo(
    () => (httpBase ? { uri: questionMediaUrl(httpBase, current.mediaId) } : null),
    [current.mediaId, httpBase],
  );
  return (
    <View style={styles.stageContainer}>
      {canNavigate ? (
        <PressHighlight
          onPress={onPrev}
          style={[styles.navButton, styles.navPrev]}
          accessibilityRole="button"
          accessibilityLabel="Previous image"
          testID="question-gallery-prev"
        >
          <ThemedChevronLeft size={24} uniProps={fgIcon} />
        </PressHighlight>
      ) : null}

      <View style={styles.stageImageWrap}>
        {source && /^(audio|video)\//.test(current.mimeType ?? "") ? (
          <ClipPlayer
            key={current.mediaId}
            uri={source.uri}
            mime={current.mimeType!}
            label={current.caption || current.optionLabel}
          />
        ) : null}
        {source && !/^(audio|video)\//.test(current.mimeType ?? "") && (
          <Image
            source={source}
            style={styles.stageImage}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
            accessibilityLabel={`${current.optionLabel}${current.caption ? ` — ${current.caption}` : ""}`}
          />
        )}
        {!source && (
          <View style={styles.stageFallback}>
            <ThemedImageIcon size={36} uniProps={mutedIcon} />
            <Text style={styles.headerMeta}>
              Connect directly to this host to view full-resolution images.
            </Text>
          </View>
        )}
      </View>

      {canNavigate ? (
        <PressHighlight
          onPress={onNext}
          style={[styles.navButton, styles.navNext]}
          accessibilityRole="button"
          accessibilityLabel="Next image"
          testID="question-gallery-next"
        >
          <ThemedChevronRight size={24} uniProps={fgIcon} />
        </PressHighlight>
      ) : null}
    </View>
  );
}

const GALLERY_NAV_KEYS = ["ArrowLeft", "ArrowRight"] as const;

function useGalleryArrowNav({
  canNavigate,
  onPrev,
  onNext,
}: {
  canNavigate: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const modalLayer = useGlobalOverlayLayer("modal", true);
  const handleKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key === "ArrowLeft" && canNavigate) {
        event.preventDefault();
        event.stopPropagation();
        onPrev();
        return true;
      }
      if (event.key === "ArrowRight" && canNavigate) {
        event.preventDefault();
        event.stopPropagation();
        onNext();
        return true;
      }
      return false;
    },
    [canNavigate, onNext, onPrev],
  );
  return useOverlayRegistration({
    keys: GALLERY_NAV_KEYS,
    active: canNavigate,
    layer: modalLayer,
    onKeyDown: handleKeyDown,
  });
}

function GalleryGridToggleButton({
  showAllGrid,
  onToggle,
}: {
  showAllGrid: boolean;
  onToggle: () => void;
}) {
  const isTouch = useVortonTouch();
  const buttonStyle = useMemo(
    () => [
      styles.iconButton,
      isTouch ? styles.iconButtonTouch : styles.iconButtonDesktop,
      showAllGrid && styles.iconButtonActive,
    ],
    [isTouch, showAllGrid],
  );
  const label = showAllGrid ? "Single image view" : "View all tiles";
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={onToggle}
          style={buttonStyle}
          accessibilityRole="button"
          accessibilityLabel={label}
          testID="question-gallery-grid-toggle"
        >
          <ThemedGrid size={17} uniProps={fgIcon} />
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="bottom" offset={6}>
        <TooltipText label={label} />
      </TooltipContent>
    </Tooltip>
  );
}

function GalleryFooter({
  current,
  slides,
  safeIndex,
  showAllGrid,
  httpBase,
  isOpen,
  isMulti,
  isCurrentSelected,
  canAnswer,
  pending,
  hasAction,
  onPrimaryAction,
  onChooseSlide,
}: {
  current: QuestionGallerySlide;
  slides: readonly QuestionGallerySlide[];
  safeIndex: number;
  showAllGrid: boolean;
  httpBase: string | null;
  isOpen: boolean;
  isMulti: boolean;
  isCurrentSelected: boolean;
  canAnswer: boolean;
  pending: boolean;
  hasAction: boolean;
  onPrimaryAction: () => void;
  onChooseSlide: (idx: number) => void;
}) {
  const detail = current.caption ?? current.optionDescription;
  return (
    <View style={styles.footer}>
      <View style={styles.footerRow}>
        <View style={styles.footerInfo}>
          <Text style={styles.footerOptionTitle} numberOfLines={1}>
            {current.optionLabel}
          </Text>
          {detail ? (
            <LinkedText style={styles.footerOptionDesc} numberOfLines={2}>
              {detail}
            </LinkedText>
          ) : null}
        </View>
        {isOpen && hasAction ? (
          <Button
            variant={isMulti && isCurrentSelected ? "secondary" : "default"}
            size="md"
            leftIcon={isMulti && isCurrentSelected ? Check : undefined}
            disabled={!canAnswer || pending}
            loading={pending}
            onPress={onPrimaryAction}
            style={styles.selectButton}
            testID="question-gallery-select-option"
          >
            {selectActionLabel(isMulti, isCurrentSelected, current.optionLabel)}
          </Button>
        ) : null}
      </View>

      {slides.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.strip}
          testID="question-gallery-strip"
        >
          {slides.map((slide, idx) => (
            <GalleryStripTile
              key={slide.key}
              slide={slide}
              idx={idx}
              active={idx === safeIndex && !showAllGrid}
              httpBase={httpBase}
              onChooseSlide={onChooseSlide}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/**
 * Full-screen gallery lightbox for all preview images associated with one Open Question.
 * Supports prev/next (buttons + arrow keys), a full tile overview / thumbnail strip of every
 * image in the question, and direct option selection from the lightbox footer.
 */
export function QuestionMediaGalleryModal({
  question,
  slides,
  initialIndex,
  httpBase,
  canAnswer,
  pending,
  selectedOptionIds,
  onSelectOption,
  onToggleMultiOption,
  onClose,
}: {
  question: AgentQuestion;
  slides: readonly QuestionGallerySlide[];
  initialIndex: number;
  httpBase: string | null;
  canAnswer: boolean;
  pending: boolean;
  selectedOptionIds?: readonly string[];
  onSelectOption?: (optionId: string) => void;
  onToggleMultiOption?: (optionId: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() =>
    Math.max(0, Math.min(initialIndex, Math.max(0, slides.length - 1))),
  );
  const [showAllGrid, setShowAllGrid] = useState(false);

  const safeIndex = Math.max(0, Math.min(index, Math.max(0, slides.length - 1)));
  const current = slides[safeIndex];
  const canNavigate = slides.length > 1;

  const goPrev = useCallback(() => {
    setShowAllGrid(false);
    setIndex((currentIdx) => (currentIdx <= 0 ? slides.length - 1 : currentIdx - 1));
  }, [slides.length]);

  const goNext = useCallback(() => {
    setShowAllGrid(false);
    setIndex((currentIdx) => (currentIdx >= slides.length - 1 ? 0 : currentIdx + 1));
  }, [slides.length]);

  const toggleGrid = useCallback(() => setShowAllGrid((v) => !v), []);
  const chooseSlide = useCallback((idx: number) => {
    setIndex(idx);
    setShowAllGrid(false);
  }, []);

  const setArrowScope = useGalleryArrowNav({
    canNavigate,
    onPrev: goPrev,
    onNext: goNext,
  });

  const isMulti = question.input?.kind === "multi";
  const isOpen = question.status === "open";
  const currentOptionId = current?.optionId ?? "";
  const isCurrentSelected = Boolean(selectedOptionIds?.includes(currentOptionId));

  const handlePrimaryAction = useCallback(() => {
    if (!isOpen || !canAnswer || pending || !currentOptionId) return;
    if (isMulti) {
      onToggleMultiOption?.(currentOptionId);
    } else {
      onSelectOption?.(currentOptionId);
      onClose();
    }
  }, [
    canAnswer,
    currentOptionId,
    isMulti,
    isOpen,
    onClose,
    onSelectOption,
    onToggleMultiOption,
    pending,
  ]);

  const headerSubtitle = current
    ? `${current.optionLabel}${current.caption ? ` · ${current.caption}` : ""} (${safeIndex + 1} / ${slides.length})`
    : "";

  const header = useMemo(
    () => ({
      leading: MODAL_ICON,
      title: question.question,
      subtitle: (
        <Text style={styles.headerMeta} numberOfLines={1}>
          {headerSubtitle}
        </Text>
      ),
      actions:
        slides.length > 1 ? (
          <GalleryGridToggleButton showAllGrid={showAllGrid} onToggle={toggleGrid} />
        ) : undefined,
    }),
    [headerSubtitle, question.question, showAllGrid, slides.length, toggleGrid],
  );

  const openArtifactLink = useArtifactLinkOpener();
  const contextBridge = useMemo<ContextBridge | null>(
    () =>
      openArtifactLink
        ? (content) => (
            <ArtifactLinkContext.Provider value={openArtifactLink}>
              {content}
            </ArtifactLinkContext.Provider>
          )
        : null,
    [openArtifactLink],
  );

  if (!current) return null;

  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={header}
      snapPoints={FULL_SHEET_SNAP_POINTS}
      desktopMaxWidth={1240}
      desktopHeight="92%"
      scrollable={false}
      contentStyle={styles.sheetContentFlush}
      contextBridge={contextBridge}
      testID="question-media-gallery"
    >
      <View ref={setArrowScope} style={styles.root}>
        {showAllGrid ? (
          <ScrollView
            style={styles.gridScroll}
            contentContainerStyle={styles.gridContent}
            testID="question-gallery-grid"
          >
            {slides.map((slide, idx) => (
              <GalleryGridTile
                key={slide.key}
                slide={slide}
                idx={idx}
                active={idx === safeIndex}
                httpBase={httpBase}
                onChooseSlide={chooseSlide}
              />
            ))}
          </ScrollView>
        ) : (
          <GalleryStage
            current={current}
            httpBase={httpBase}
            canNavigate={canNavigate}
            onPrev={goPrev}
            onNext={goNext}
          />
        )}

        <GalleryFooter
          current={current}
          slides={slides}
          safeIndex={safeIndex}
          showAllGrid={showAllGrid}
          httpBase={httpBase}
          isOpen={isOpen}
          isMulti={isMulti}
          isCurrentSelected={isCurrentSelected}
          canAnswer={canAnswer}
          pending={pending}
          hasAction={Boolean(onSelectOption || onToggleMultiOption)}
          onPrimaryAction={handlePrimaryAction}
          onChooseSlide={chooseSlide}
        />
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  clipColumn: { flex: 1, minWidth: 100 },
  tile: {
    width: 60,
    height: 44,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
    backgroundColor: theme.colors.surface2,
    flexShrink: 0,
    position: "relative",
  },
  tileImage: { width: "100%", height: "100%" },
  tilePlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  plusBadge: {
    position: "absolute",
    right: 3,
    bottom: 3,
    backgroundColor: "rgba(0,0,0,0.75)",
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  plusBadgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
  },
  sheetContentFlush: {
    padding: 0,
    gap: 0,
    flex: 1,
    minHeight: 0,
  },
  root: {
    flex: 1,
    minHeight: 0,
    justifyContent: "space-between",
    backgroundColor: theme.colors.surface0,
  },
  headerMeta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  iconButton: {
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    ...hoverStyle({ backgroundColor: theme.colors.surface2 }),
  },
  iconButtonDesktop: { width: 32, height: 32 },
  iconButtonTouch: { width: 44, height: 44 },
  iconButtonActive: {
    backgroundColor: theme.colors.surface2,
  },
  stageContainer: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    backgroundColor: theme.colors.background,
    position: "relative",
  },
  stageImageWrap: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  stageImage: {
    width: "100%",
    height: "100%",
  },
  stageFallback: {
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  navButton: {
    width: 48,
    height: 48,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  navPrev: { marginRight: theme.spacing[2] },
  navNext: { marginLeft: theme.spacing[2] },
  gridScroll: { flex: 1 },
  gridContent: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  gridTile: {
    width: 240,
    borderRadius: theme.borderRadius.md,
    borderWidth: 2,
    borderColor: theme.colors.border,
    overflow: "hidden",
    backgroundColor: theme.colors.surface1,
  },
  gridTileActive: {
    borderColor: theme.colors.accent,
  },
  gridTileImage: {
    width: "100%",
    aspectRatio: 16 / 10,
  },
  gridTileCaption: {
    padding: theme.spacing[2],
    gap: 2,
  },
  gridTileOption: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  gridTileSub: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.divider,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[3],
  },
  footerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  footerInfo: { flex: 1, minWidth: 180, gap: 2 },
  footerOptionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  footerOptionDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  selectButton: { minHeight: 44 },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  stripTile: {
    width: 112,
    height: 70,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 2,
    borderColor: theme.colors.border,
    overflow: "hidden",
    backgroundColor: theme.colors.surface2,
    position: "relative",
  },
  stripTileActive: {
    borderColor: theme.colors.accent,
  },
  stripImage: { width: "100%", height: "100%" },
  stripLabel: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.68)",
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  stripLabelText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: theme.fontWeight.medium,
  },
}));
