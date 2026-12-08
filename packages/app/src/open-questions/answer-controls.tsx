import {
  questionAllowsOther,
  questionOptions,
  type AgentQuestion,
  type QuestionOption,
} from "@getpaseo/protocol/agent-questions";
import { CheckSquare, Sparkles, Square, Trash2 } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { LinkedText } from "@/components/ui/linked-text";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipText, TooltipTrigger } from "@/components/ui/tooltip";
import { isNative, isWeb } from "@/constants/platform";
import type { ForgeShorthand } from "@/git/forge-shorthand";
import { usePreviewsHttpBase } from "@/previews/use-previews";
import { hoverStyle } from "@/styles/hover";
import { useIsOnSidebarSurface } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";
import { useVortonTouch } from "@/vorton-touch";
import { EVERY_CARD, useQuestionDraft, type DraftExtra } from "./drafts";
import {
  collectQuestionGallerySlides,
  OptionMediaTile,
  QuestionMediaGalleryModal,
} from "./media-gallery";
import { composeOptionAnswer, composeTextAnswer, type ComposedAnswer } from "./model";

/** Long recommendations get a taller field so the owner can read what they are accepting. */
const MULTILINE_THRESHOLD = 60;
const ThemedTrash = withUnistyles(Trash2);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const DISABLED_STATE = { disabled: true };
const ENABLED_STATE = { disabled: false };

interface ControlsProps {
  serverId?: string;
  question: AgentQuestion;
  canAnswer: boolean;
  pending: boolean;
  onAnswer: (answer: ComposedAnswer) => void;
  canDismiss?: boolean;
  dismissing?: boolean;
  onRequestDismiss?: () => void;
  shorthand?: ForgeShorthand | null;
  testIDPrefix: string;
}

function DeleteQuestionButton({
  questionId,
  disabled,
  onPress,
  testIDPrefix,
}: {
  questionId: string;
  disabled: boolean;
  onPress: () => void;
  testIDPrefix: string;
}) {
  const isTouch = useVortonTouch();
  const onSidebarSurface = useIsOnSidebarSurface();
  const buttonStyle = useMemo(
    () => [
      styles.deleteButton,
      isTouch ? styles.deleteButtonTouch : styles.deleteButtonDesktop,
      !disabled &&
        (onSidebarSurface ? styles.deleteButtonSidebarHoverable : styles.deleteButtonHoverable),
      disabled && styles.deleteButtonDisabled,
    ],
    [disabled, isTouch, onSidebarSurface],
  );
  return (
    <Tooltip enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <PressHighlight
          onPress={onPress}
          disabled={disabled}
          style={buttonStyle}
          accessibilityRole="button"
          accessibilityLabel="Delete question"
          accessibilityState={disabled ? DISABLED_STATE : ENABLED_STATE}
          testID={`${testIDPrefix}-delete-${questionId}`}
        >
          {isWeb ? (
            <Trash2 size={15} color="currentColor" />
          ) : (
            <ThemedTrash size={15} uniProps={mutedIcon} />
          )}
        </PressHighlight>
      </TooltipTrigger>
      <TooltipContent side="top" offset={6}>
        <TooltipText label="Delete question" description="Remove without answering" />
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Answer controls for one question. Free-text questions get one editable field pre-filled with the
 * recommendation. Button questions answer in one click, with an optional note and, unless the agent
 * turned it off, an Other answer for when none of the options fit.
 */
export function QuestionAnswerControls(props: ControlsProps) {
  const kind = props.question.input?.kind ?? "text";
  return kind === "text" ? <TextAnswer {...props} /> : <OptionAnswer {...props} />;
}

function TextAnswer({
  question,
  canAnswer,
  pending,
  onAnswer,
  canDismiss = false,
  dismissing = false,
  onRequestDismiss,
  testIDPrefix,
}: ControlsProps) {
  const recommended = question.recommendedDefault;
  // Shared with every other card showing this question, such as the left sidebar's.
  const { text: draft, textResetKey, setText } = useQuestionDraft(question.id, recommended);
  const setDraft = useCallback((value: string) => setText(value), [setText]);
  const multiline =
    (question.input?.kind === "text" && question.input.multiline === true) ||
    recommended.length > MULTILINE_THRESHOLD;
  const composed = composeTextAnswer(question, draft);
  const edited = composed.source === "edited";
  const send = useCallback(() => {
    if (composed.answer) onAnswer(composed);
  }, [composed, onAnswer]);
  const reset = useCallback(() => setText(recommended, EVERY_CARD), [recommended, setText]);
  return (
    <View style={styles.stack}>
      <FormTextInput
        size="md"
        initialValue={draft}
        resetKey={textResetKey}
        onChangeText={setDraft}
        onSubmitEditing={multiline ? undefined : send}
        editable={canAnswer}
        multiline={multiline}
        selectTextOnFocus
        maxLength={4000}
        accessibilityLabel={`Answer: ${question.question}`}
        testID={`${testIDPrefix}-answer-${question.id}`}
      />
      <View style={styles.footerActions}>
        <Button
          variant="default"
          size="md"
          disabled={!canAnswer || !composed.answer}
          loading={pending}
          onPress={send}
          testID={`${testIDPrefix}-send-${question.id}`}
        >
          {edited ? "Send answer" : "Accept recommendation"}
        </Button>
        {edited ? (
          <Button
            variant="ghost"
            size="md"
            onPress={reset}
            testID={`${testIDPrefix}-reset-${question.id}`}
          >
            Reset
          </Button>
        ) : null}
        {onRequestDismiss ? (
          <DeleteQuestionButton
            questionId={question.id}
            disabled={!canDismiss || pending || dismissing}
            onPress={onRequestDismiss}
            testIDPrefix={testIDPrefix}
          />
        ) : null}
      </View>
    </View>
  );
}

type Extra = DraftExtra;

function OptionExtraControls({
  question,
  extra,
  text,
  extraResetKey,
  multi,
  canAnswer,
  disabled,
  canDismiss,
  dismissing,
  onChangeText,
  onOpenNote,
  onOpenOther,
  onSendOther,
  onRequestDismiss,
  testIDPrefix,
}: {
  question: AgentQuestion;
  extra: Extra;
  text: string;
  extraResetKey: string;
  multi: boolean;
  canAnswer: boolean;
  disabled: boolean;
  canDismiss: boolean;
  dismissing: boolean;
  onChangeText: (value: string) => void;
  onOpenNote: () => void;
  onOpenOther: () => void;
  onSendOther: () => void;
  onRequestDismiss?: () => void;
  shorthand?: ForgeShorthand | null;
  testIDPrefix: string;
}) {
  return (
    <>
      {extra ? (
        <FormTextInput
          size="md"
          initialValue={text}
          resetKey={extraResetKey}
          onChangeText={onChangeText}
          onSubmitEditing={extra === "other" ? onSendOther : undefined}
          editable={canAnswer}
          maxLength={extra === "note" ? 2000 : 4000}
          placeholder={extraPlaceholder(extra, multi)}
          accessibilityLabel={extra === "note" ? "Note" : `Other answer: ${question.question}`}
          testID={`${testIDPrefix}-${extra}-${question.id}`}
        />
      ) : null}
      <View style={styles.footerActions}>
        <Button
          variant="ghost"
          size="md"
          onPress={onOpenNote}
          disabled={!canAnswer}
          testID={`${testIDPrefix}-add-note-${question.id}`}
        >
          {extra === "note" ? "Remove note" : "Add note"}
        </Button>
        {questionAllowsOther(question.input) ? (
          <Button
            variant="ghost"
            size="md"
            onPress={onOpenOther}
            disabled={!canAnswer}
            testID={`${testIDPrefix}-other-${question.id}`}
          >
            {extra === "other" ? "Cancel" : "Other answer"}
          </Button>
        ) : null}
        {extra === "other" ? (
          <Button
            variant="secondary"
            size="md"
            disabled={disabled || !text.trim()}
            onPress={onSendOther}
            testID={`${testIDPrefix}-send-other-${question.id}`}
          >
            Send
          </Button>
        ) : null}
        {onRequestDismiss ? (
          <DeleteQuestionButton
            questionId={question.id}
            disabled={!canDismiss || disabled || dismissing}
            onPress={onRequestDismiss}
            testIDPrefix={testIDPrefix}
          />
        ) : null}
      </View>
    </>
  );
}

function OptionAnswer({
  serverId,
  question,
  canAnswer,
  pending,
  onAnswer,
  canDismiss = false,
  dismissing = false,
  onRequestDismiss,
  shorthand,
  testIDPrefix,
}: ControlsProps) {
  const input = question.input;
  const options = useMemo(() => questionOptions(input), [input]);
  const slides = useMemo(() => collectQuestionGallerySlides(question), [question]);
  const httpBase = usePreviewsHttpBase(serverId ?? "");
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const openOptionMedia = useCallback(
    (optionId: string) => {
      const idx = slides.findIndex((slide) => slide.optionId === optionId);
      setGalleryIndex(idx >= 0 ? idx : 0);
    },
    [slides],
  );
  const closeGallery = useCallback(() => setGalleryIndex(null), []);
  const recommended = useMemo(
    () => new Set(question.recommendedOptionIds ?? []),
    [question.recommendedOptionIds],
  );
  const multi = input?.kind === "multi";
  const draft = useQuestionDraft(question.id, question.recommendedDefault);
  const { setSelected, extra, setExtra, setExtraText } = draft;
  const selected = useMemo(() => draft.selected ?? [...recommended], [draft.selected, recommended]);
  const text = draft.extraText;
  const note = extra === "note" ? text : "";

  const choose = useCallback(
    (id: string) => onAnswer(composeOptionAnswer(question, [id], note)),
    [note, onAnswer, question],
  );
  const toggle = useCallback(
    (id: string) =>
      setSelected((current) => {
        const base = current ?? [...recommended];
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
      }),
    [recommended, setSelected],
  );
  const submitMulti = useCallback(
    () => onAnswer(composeOptionAnswer(question, selected, note)),
    [note, onAnswer, question, selected],
  );
  const sendOther = useCallback(() => {
    const composed = composeTextAnswer(question, text);
    if (composed.answer) onAnswer(composed);
  }, [onAnswer, question, text]);
  const openNote = useCallback(
    () => setExtra((value) => (value === "note" ? null : "note")),
    [setExtra],
  );
  const openOther = useCallback(
    () => setExtra((value) => (value === "other" ? null : "other")),
    [setExtra],
  );

  const range = multi ? multiRange(input, options.length) : null;
  const selectionFits = range ? selected.length >= range.min && selected.length <= range.max : true;
  const disabled = !canAnswer || pending;

  return (
    <View style={styles.stack}>
      <OptionList
        question={question}
        options={options}
        recommended={recommended}
        selected={selected}
        disabled={disabled}
        httpBase={httpBase}
        onChoose={choose}
        onToggle={toggle}
        onOpenMedia={openOptionMedia}
        shorthand={shorthand}
        testIDPrefix={testIDPrefix}
      />
      {galleryIndex !== null && slides.length > 0 ? (
        <QuestionMediaGalleryModal
          question={question}
          slides={slides}
          initialIndex={galleryIndex}
          httpBase={httpBase}
          canAnswer={canAnswer}
          pending={pending}
          selectedOptionIds={selected}
          onSelectOption={choose}
          onToggleMultiOption={toggle}
          onClose={closeGallery}
        />
      ) : null}
      {multi ? (
        <View style={styles.actions}>
          <Button
            variant="default"
            size="md"
            disabled={disabled || !selectionFits}
            loading={pending}
            onPress={submitMulti}
            testID={`${testIDPrefix}-submit-${question.id}`}
          >
            Send selection
          </Button>
          {range && !selectionFits ? (
            <Text style={styles.description}>{rangeHint(range)}</Text>
          ) : null}
        </View>
      ) : null}
      <OptionExtraControls
        question={question}
        extra={extra}
        text={text}
        extraResetKey={draft.extraResetKey}
        multi={multi}
        canAnswer={canAnswer}
        disabled={disabled}
        canDismiss={canDismiss}
        dismissing={dismissing}
        onChangeText={setExtraText}
        onOpenNote={openNote}
        onOpenOther={openOther}
        onSendOther={sendOther}
        onRequestDismiss={onRequestDismiss}
        testIDPrefix={testIDPrefix}
      />
    </View>
  );
}

function OptionList({
  question,
  options,
  recommended,
  selected,
  disabled,
  httpBase,
  onChoose,
  onToggle,
  onOpenMedia,
  shorthand,
  testIDPrefix,
}: {
  question: AgentQuestion;
  options: QuestionOption[];
  recommended: ReadonlySet<string>;
  selected: readonly string[];
  disabled: boolean;
  httpBase: string | null;
  onChoose: (id: string) => void;
  onToggle: (id: string) => void;
  onOpenMedia: (optionId: string) => void;
  shorthand?: ForgeShorthand | null;
  testIDPrefix: string;
}) {
  const kind = question.input?.kind;
  const onSidebarSurface = useIsOnSidebarSurface();
  const optionHoverStyle = onSidebarSurface
    ? styles.optionRowSidebarHoverable
    : styles.optionRowRaisedHoverable;
  if (kind === "confirm")
    return (
      <View style={styles.actions}>
        {options.map((option) => (
          <OptionButton
            key={option.id}
            option={option}
            recommended={recommended.has(option.id)}
            disabled={disabled}
            onChoose={onChoose}
            testID={`${testIDPrefix}-option-${question.id}-${option.id}`}
          />
        ))}
      </View>
    );
  if (kind === "choice")
    return (
      <View style={styles.optionList}>
        {options.map((option) => (
          <View
            key={option.id}
            style={[styles.choice, optionHoverStyle]}
            testID={`${testIDPrefix}-choice-row-${question.id}-${option.id}`}
          >
            <View style={styles.optionRow}>
              <View style={styles.optionButtonWrap}>
                <OptionButton
                  option={option}
                  recommended={recommended.has(option.id)}
                  disabled={disabled}
                  onChoose={onChoose}
                  testID={`${testIDPrefix}-option-${question.id}-${option.id}`}
                />
              </View>
              <OptionMediaTile
                option={option}
                httpBase={httpBase}
                onOpen={onOpenMedia}
                testID={`${testIDPrefix}-option-media-${question.id}-${option.id}`}
              />
            </View>
            {option.description ? (
              <LinkedText
                selectable={isNative || undefined}
                style={styles.description}
                shorthand={shorthand}
              >
                {option.description}
              </LinkedText>
            ) : null}
          </View>
        ))}
      </View>
    );
  return (
    <View style={styles.optionList}>
      {options.map((option) => (
        <View
          key={option.id}
          style={[styles.multiOptionRow, optionHoverStyle]}
          testID={`${testIDPrefix}-multi-row-${question.id}-${option.id}`}
        >
          <View style={styles.optionCheckWrap}>
            <CheckRow
              option={option}
              checked={selected.includes(option.id)}
              recommended={recommended.has(option.id)}
              disabled={disabled}
              onToggle={onToggle}
              testID={`${testIDPrefix}-option-${question.id}-${option.id}`}
            />
            {option.description ? (
              <LinkedText
                selectable={isNative || undefined}
                style={[styles.description, styles.checkDescription]}
                shorthand={shorthand}
              >
                {option.description}
              </LinkedText>
            ) : null}
          </View>
          <OptionMediaTile
            option={option}
            httpBase={httpBase}
            onOpen={onOpenMedia}
            testID={`${testIDPrefix}-option-media-${question.id}-${option.id}`}
          />
        </View>
      ))}
    </View>
  );
}

function OptionButton({
  option,
  recommended,
  disabled,
  onChoose,
  testID,
}: {
  option: QuestionOption;
  recommended: boolean;
  disabled: boolean;
  onChoose: (id: string) => void;
  testID: string;
}) {
  const press = useCallback(() => onChoose(option.id), [onChoose, option.id]);
  return (
    <Button
      variant={recommended ? "default" : "secondary"}
      size="md"
      leftIcon={recommended ? Sparkles : undefined}
      disabled={disabled}
      onPress={press}
      accessibilityLabel={recommended ? `${option.label}, recommended` : option.label}
      testID={testID}
    >
      {option.label}
    </Button>
  );
}

function CheckRow({
  option,
  checked,
  recommended,
  disabled,
  onToggle,
  testID,
}: {
  option: QuestionOption;
  checked: boolean;
  recommended: boolean;
  disabled: boolean;
  onToggle: (id: string) => void;
  testID: string;
}) {
  const press = useCallback(() => onToggle(option.id), [onToggle, option.id]);
  const accessibilityState = useMemo(() => ({ checked, disabled }), [checked, disabled]);
  const Icon = checked ? CheckSquare : Square;
  return (
    <PressHighlight
      accessibilityRole="checkbox"
      accessibilityLabel={recommended ? `${option.label}, recommended` : option.label}
      accessibilityState={accessibilityState}
      aria-checked={checked}
      disabled={disabled}
      onPress={press}
      style={styles.checkRow}
      testID={testID}
    >
      <Icon size={18} color={styles.label.color} />
      <View style={styles.checkText}>
        <Text style={styles.label}>
          {option.label}
          {recommended ? <Text style={styles.recommendedTag}> · Recommended</Text> : null}
        </Text>
      </View>
    </PressHighlight>
  );
}

function extraPlaceholder(extra: Exclude<Extra, null>, multi: boolean): string {
  if (extra === "other") return "Your own answer";
  return multi ? "Note sent with your selection" : "Note sent with the option you choose";
}

function multiRange(input: AgentQuestion["input"], total: number): { min: number; max: number } {
  if (input?.kind !== "multi") return { min: 0, max: total };
  return { min: input.min ?? 0, max: Math.min(input.max ?? total, total) };
}

function rangeHint({ min, max }: { min: number; max: number }): string {
  if (min === max) return `Choose ${min}.`;
  return `Choose ${min} to ${max}.`;
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[2] },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  footerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    width: "100%",
  },
  deleteButton: {
    marginLeft: "auto",
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    ...(isWeb ? { userSelect: "none" as const } : {}),
    _web: { color: theme.colors.foregroundMuted },
  },
  deleteButtonDesktop: { width: 32, height: 32 },
  deleteButtonTouch: { width: 44, height: 44 },
  deleteButtonHoverable: hoverStyle({
    backgroundColor: theme.colors.surface2,
    color: theme.colors.statusDanger,
  }),
  deleteButtonSidebarHoverable: hoverStyle({
    backgroundColor: theme.colors.surfaceSidebarHover,
    color: theme.colors.statusDanger,
  }),
  deleteButtonDisabled: { opacity: 0.45 },
  optionList: { gap: theme.spacing[0.5] },
  // Non-clickable hover container that visually groups each option button, its preview thumbnail,
  // and its description as one clear row without making empty space a click target.
  choice: {
    gap: theme.spacing[1.5],
    marginHorizontal: -theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    width: "100%",
  },
  multiOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  optionRowSidebarHoverable: hoverStyle({ backgroundColor: theme.colors.surfaceSidebarHover }),
  optionRowRaisedHoverable: hoverStyle({ backgroundColor: theme.colors.surface2 }),
  optionButtonWrap: { flexShrink: 1, alignItems: "flex-start" },
  optionCheckWrap: { flex: 1, minWidth: 0, gap: theme.spacing[0.5] },
  checkRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    ...(isWeb ? { userSelect: "none" as const } : {}),
  },
  checkDescription: { paddingLeft: 18 + theme.spacing[2] },
  checkText: { flex: 1, minWidth: 0, gap: theme.spacing[0.5] },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  recommendedTag: { color: theme.colors.foregroundMuted },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
}));
