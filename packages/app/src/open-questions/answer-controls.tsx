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
import { EVERY_CARD, sameComposer, useQuestionDraft, type DraftComposer } from "./drafts";
import {
  collectQuestionGallerySlides,
  OptionMediaTile,
  QuestionMediaGalleryModal,
} from "./media-gallery";
import {
  composeOptionAnswer,
  composeTextAnswer,
  answerName,
  optionButtonLabel,
  type ComposedAnswer,
} from "./model";
import { NoteButton } from "./note-button";

/** Long recommendations get a taller field so the owner can read what they are accepting. */
const MULTILINE_THRESHOLD = 60;
/** The daemon's limits for a note and for a written answer. */
const NOTE_MAX_LENGTH = 2000;
const ANSWER_MAX_LENGTH = 4000;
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
 * recommendation. Button questions answer in one click; each answer has its own note button, an
 * answer the agent marked as needing words opens its box first, and unless the agent turned it off
 * an Other answer covers the case where none of the options fit.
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
    recommended.length > MULTILINE_THRESHOLD ||
    // A line break in the default shows as one: a single-line input would drop it.
    // KNOWN-LIMITATION(question-default-newline-enter): with a line break in the recommended
    // default the field is multi-line, so Enter adds a line instead of sending; accepted because
    // a single-line field would drop the owner's line breaks, and the Send button still
    // sends; to close: send on Enter and add a line on Shift+Enter in multi-line answer fields.
    recommended.includes("\n");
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
        maxLength={ANSWER_MAX_LENGTH}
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

/**
 * The one answer box, opened under whatever it belongs to: an option's note, the Other answer, or
 * a tick-box selection's note. Its Send names the answer it sends.
 */
function AnswerComposer({
  label,
  placeholder,
  sendLabel,
  value,
  resetKey,
  required,
  maxLength = NOTE_MAX_LENGTH,
  autoFocus,
  canAnswer,
  pending,
  onChangeText,
  onSend,
  onCancel,
  testID,
}: {
  label: string;
  placeholder: string;
  sendLabel?: string;
  value: string;
  resetKey: string;
  required: boolean;
  maxLength?: number;
  autoFocus: boolean;
  canAnswer: boolean;
  pending: boolean;
  onChangeText: (value: string) => void;
  onSend?: () => void;
  onCancel?: () => void;
  testID: string;
}) {
  const ready = canAnswer && !pending && (!required || value.trim().length > 0);
  const submit = useCallback(() => {
    if (ready) onSend?.();
  }, [onSend, ready]);
  const cancelOnEscape = useCallback(
    (event: { nativeEvent: { key: string } }) => {
      if (event.nativeEvent.key === "Escape") onCancel?.();
    },
    [onCancel],
  );
  return (
    <View style={styles.composer}>
      <FormTextInput
        size="md"
        initialValue={value}
        resetKey={resetKey}
        onChangeText={onChangeText}
        onSubmitEditing={onSend ? submit : undefined}
        editable={canAnswer}
        autoFocus={autoFocus}
        onKeyPress={onCancel ? cancelOnEscape : undefined}
        maxLength={maxLength}
        placeholder={placeholder}
        accessibilityLabel={label}
        testID={testID}
      />
      {onSend ? (
        <View style={styles.composerActions}>
          {onCancel ? (
            <Button variant="ghost" size="md" onPress={onCancel} testID={`${testID}-cancel`}>
              Cancel
            </Button>
          ) : null}
          <Button
            variant="default"
            size="md"
            disabled={!ready}
            loading={pending}
            onPress={submit}
            testID={`${testID}-send`}
          >
            {sendLabel ?? "Send"}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

interface ComposerState {
  composer: DraftComposer;
  /** True only in the card that opened the box. */
  autoFocus: boolean;
  text: string;
  resetKey: string;
  canAnswer: boolean;
  pending: boolean;
  onChangeText: (value: string) => void;
  onClose: () => void;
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
  const { setSelected, setComposer, setComposerText } = draft;
  // A box for an option the agent has since removed is treated as closed.
  const composer = useMemo<DraftComposer>(() => {
    const open = draft.composer;
    if (open?.kind === "note" && !options.some((option) => option.id === open.optionId))
      return null;
    return open;
  }, [draft.composer, options]);
  const selected = useMemo(() => draft.selected ?? [...recommended], [draft.selected, recommended]);
  const text = draft.composerText;

  const toggleComposer = useCallback(
    (next: Exclude<DraftComposer, null>) =>
      setComposer((current) => (sameComposer(current, next) ? null : next)),
    [setComposer],
  );
  const closeComposer = useCallback(() => setComposer(() => null), [setComposer]);
  const openNote = useCallback(
    (optionId: string) => toggleComposer({ kind: "note", optionId }),
    [toggleComposer],
  );
  // Typed words are never dropped by a tap. Words in an open box go with whichever answer is
  // sent: its Send, the answer button itself, another one-tap answer, or Select in the picture
  // view. An answer that needs words opens its box instead, taking any typed words with it.
  const choose = useCallback(
    (id: string) => {
      const option = options.find((item) => item.id === id);
      if (!option) return;
      const words = composer?.kind === "note" || composer?.kind === "other" ? text : "";
      const ownBox = composer?.kind === "note" && composer.optionId === id;
      if (option.needsNote && !(ownBox && words.trim())) {
        setComposer(() => ({ kind: "note", optionId: id }));
        return;
      }
      onAnswer(composeOptionAnswer(question, [id], words));
    },
    [composer, onAnswer, options, question, setComposer, text],
  );
  const sendNote = useCallback(() => {
    if (composer?.kind === "note") choose(composer.optionId);
  }, [choose, composer]);
  const toggle = useCallback(
    (id: string) =>
      setSelected((current) => {
        const base = current ?? [...recommended];
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
      }),
    [recommended, setSelected],
  );
  const submitMulti = useCallback(
    () =>
      onAnswer(composeOptionAnswer(question, selected, composer?.kind === "selection" ? text : "")),
    [composer, onAnswer, question, selected, text],
  );
  const sendOther = useCallback(() => {
    const composed = composeTextAnswer(question, text);
    if (composed.answer) onAnswer(composed);
  }, [onAnswer, question, text]);
  const openOther = useCallback(() => toggleComposer({ kind: "other" }), [toggleComposer]);
  const openSelectionNote = useCallback(
    () => toggleComposer({ kind: "selection" }),
    [toggleComposer],
  );

  const disabled = !canAnswer || pending;
  const composerState = useMemo<ComposerState>(
    () => ({
      composer,
      autoFocus: draft.composerOpenedHere,
      text,
      resetKey: draft.composerResetKey,
      canAnswer,
      pending,
      onChangeText: setComposerText,
      onClose: closeComposer,
    }),
    [
      canAnswer,
      closeComposer,
      composer,
      draft.composerOpenedHere,
      draft.composerResetKey,
      pending,
      setComposerText,
      text,
    ],
  );

  return (
    <View style={styles.stack}>
      <OptionList
        question={question}
        options={options}
        recommended={recommended}
        selected={selected}
        disabled={disabled}
        httpBase={httpBase}
        composerState={composerState}
        onChoose={choose}
        onOpenNote={openNote}
        onSendNote={sendNote}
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
        <SelectionActions
          question={question}
          optionCount={options.length}
          selected={selected}
          disabled={disabled}
          composerState={composerState}
          onSubmit={submitMulti}
          onOpenNote={openSelectionNote}
          testIDPrefix={testIDPrefix}
        />
      ) : null}
      <OtherAnswerFooter
        question={question}
        disabled={disabled}
        canDismiss={canDismiss}
        dismissing={dismissing}
        onRequestDismiss={onRequestDismiss}
        composerState={composerState}
        onOpenOther={openOther}
        onSendOther={sendOther}
        testIDPrefix={testIDPrefix}
      />
    </View>
  );
}

/** A tick-box question's Send, with the one note that goes with the whole selection beside it. */
function SelectionActions({
  question,
  optionCount,
  selected,
  disabled,
  composerState,
  onSubmit,
  onOpenNote,
  testIDPrefix,
}: {
  question: AgentQuestion;
  optionCount: number;
  selected: readonly string[];
  disabled: boolean;
  composerState: ComposerState;
  onSubmit: () => void;
  onOpenNote: () => void;
  testIDPrefix: string;
}) {
  const range = multiRange(question.input, optionCount);
  const fits = selected.length >= range.min && selected.length <= range.max;
  const open = composerState.composer?.kind === "selection";
  return (
    <>
      <View style={styles.actions}>
        <Button
          variant="default"
          size="md"
          disabled={disabled || !fits}
          loading={composerState.pending}
          onPress={onSubmit}
          testID={`${testIDPrefix}-submit-${question.id}`}
        >
          Send selection
        </Button>
        <NoteButton
          label="your selection"
          open={open}
          disabled={!composerState.canAnswer}
          onPress={onOpenNote}
          testID={`${testIDPrefix}-add-note-${question.id}`}
        />
        {fits ? null : <Text style={styles.description}>{rangeHint(range)}</Text>}
      </View>
      {open ? (
        <AnswerComposer
          label="Note on your selection"
          placeholder="Sent with your selection"
          value={composerState.text}
          resetKey={composerState.resetKey}
          required={false}
          autoFocus={composerState.autoFocus}
          canAnswer={composerState.canAnswer}
          pending={composerState.pending}
          onChangeText={composerState.onChangeText}
          testID={`${testIDPrefix}-note-${question.id}`}
        />
      ) : null}
    </>
  );
}

/** Other answer opens its own box in place; the delete control sits at the far end. */
function OtherAnswerFooter({
  question,
  disabled,
  canDismiss,
  dismissing,
  onRequestDismiss,
  composerState,
  onOpenOther,
  onSendOther,
  testIDPrefix,
}: {
  question: AgentQuestion;
  disabled: boolean;
  canDismiss: boolean;
  dismissing: boolean;
  onRequestDismiss?: () => void;
  composerState: ComposerState;
  onOpenOther: () => void;
  onSendOther: () => void;
  testIDPrefix: string;
}) {
  const otherOpen = composerState.composer?.kind === "other";
  const otherState = useMemo(
    () => ({ disabled: !composerState.canAnswer, expanded: otherOpen }),
    [composerState.canAnswer, otherOpen],
  );
  return (
    <>
      <View style={styles.footerActions}>
        {questionAllowsOther(question.input) ? (
          <Button
            variant="ghost"
            size="md"
            onPress={onOpenOther}
            disabled={!composerState.canAnswer}
            accessibilityState={otherState}
            testID={`${testIDPrefix}-other-${question.id}`}
          >
            Other answer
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
      {composerState.composer?.kind === "other" ? (
        <AnswerComposer
          label={`Other answer: ${question.question}`}
          placeholder="Your own answer"
          value={composerState.text}
          resetKey={composerState.resetKey}
          required
          maxLength={ANSWER_MAX_LENGTH}
          autoFocus={composerState.autoFocus}
          canAnswer={composerState.canAnswer}
          pending={composerState.pending}
          onChangeText={composerState.onChangeText}
          onSend={onSendOther}
          onCancel={composerState.onClose}
          testID={`${testIDPrefix}-other-answer-${question.id}`}
        />
      ) : null}
    </>
  );
}

/** One answer button with its note button, and its box when open. */
function OptionWithNote({
  question,
  option,
  recommended,
  disabled,
  composerState,
  onChoose,
  onOpenNote,
  testIDPrefix,
}: {
  question: AgentQuestion;
  option: QuestionOption;
  recommended: boolean;
  disabled: boolean;
  composerState: ComposerState;
  onChoose: (id: string) => void;
  onOpenNote: (id: string) => void;
  testIDPrefix: string;
}) {
  const { composer } = composerState;
  const open = composer?.kind === "note" && composer.optionId === option.id;
  const anyOpen = composer !== null;
  const openNote = useCallback(() => onOpenNote(option.id), [onOpenNote, option.id]);
  return (
    <View style={styles.optionWithNote}>
      <OptionButton
        option={option}
        // One filled button per card: an open box's Send takes over from the recommendation.
        recommended={recommended}
        filled={recommended && !anyOpen}
        chosen={open}
        disabled={disabled}
        onChoose={onChoose}
        testID={`${testIDPrefix}-option-${question.id}-${option.id}`}
      />
      {option.needsNote ? null : (
        <NoteButton
          label={answerName(option)}
          open={open}
          disabled={!composerState.canAnswer}
          onPress={openNote}
          testID={`${testIDPrefix}-add-note-${question.id}-${option.id}`}
        />
      )}
    </View>
  );
}

function OptionNoteBox({
  question,
  option,
  composerState,
  onSendNote,
  testIDPrefix,
}: {
  question: AgentQuestion;
  option: QuestionOption;
  composerState: ComposerState;
  onSendNote: () => void;
  testIDPrefix: string;
}) {
  const { composer } = composerState;
  if (composer?.kind !== "note" || composer.optionId !== option.id) return null;
  return (
    <AnswerComposer
      label={`Note for ${answerName(option)}`}
      placeholder={
        option.needsNote ? `Say what ${answerName(option)} means here` : "Optional words"
      }
      sendLabel={`Send ${answerName(option)}`}
      value={composerState.text}
      resetKey={composerState.resetKey}
      required={option.needsNote === true}
      autoFocus={composerState.autoFocus}
      canAnswer={composerState.canAnswer}
      pending={composerState.pending}
      onChangeText={composerState.onChangeText}
      onSend={onSendNote}
      onCancel={composerState.onClose}
      testID={`${testIDPrefix}-note-${question.id}-${option.id}`}
    />
  );
}

function OptionList({
  question,
  options,
  recommended,
  selected,
  disabled,
  httpBase,
  composerState,
  onChoose,
  onOpenNote,
  onSendNote,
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
  composerState: ComposerState;
  onChoose: (id: string) => void;
  onOpenNote: (id: string) => void;
  onSendNote: () => void;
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
      <View style={styles.stack}>
        <View style={styles.actions}>
          {options.map((option) => (
            <OptionWithNote
              key={option.id}
              question={question}
              option={option}
              recommended={recommended.has(option.id)}
              disabled={disabled}
              composerState={composerState}
              onChoose={onChoose}
              onOpenNote={onOpenNote}
              testIDPrefix={testIDPrefix}
            />
          ))}
        </View>
        {options.map((option) => (
          <OptionNoteBox
            key={option.id}
            question={question}
            option={option}
            composerState={composerState}
            onSendNote={onSendNote}
            testIDPrefix={testIDPrefix}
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
              <OptionWithNote
                question={question}
                option={option}
                recommended={recommended.has(option.id)}
                disabled={disabled}
                composerState={composerState}
                onChoose={onChoose}
                onOpenNote={onOpenNote}
                testIDPrefix={testIDPrefix}
              />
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
            <OptionNoteBox
              question={question}
              option={option}
              composerState={composerState}
              onSendNote={onSendNote}
              testIDPrefix={testIDPrefix}
            />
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
  filled,
  chosen,
  disabled,
  onChoose,
  testID,
}: {
  option: QuestionOption;
  recommended: boolean;
  filled: boolean;
  chosen: boolean;
  disabled: boolean;
  onChoose: (id: string) => void;
  testID: string;
}) {
  const press = useCallback(() => onChoose(option.id), [onChoose, option.id]);
  const label = optionButtonLabel(option);
  const accessibilityState = useMemo(
    () => ({ disabled, ...(option.needsNote ? { expanded: chosen } : {}) }),
    [chosen, disabled, option.needsNote],
  );
  return (
    <Button
      variant={filled ? "default" : "secondary"}
      size="md"
      leftIcon={recommended ? Sparkles : undefined}
      disabled={disabled}
      onPress={press}
      // Long labels wrap instead of pushing the note button off the card.
      style={styles.optionButton}
      accessibilityLabel={recommended ? `${label}, recommended` : label}
      accessibilityState={accessibilityState}
      testID={testID}
    >
      {label}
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
  optionWithNote: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    // Room between a one-tap answer and its note button, so a near miss does not send.
    gap: theme.spacing[3],
  },
  optionButton: { flexShrink: 1 },
  composer: { gap: theme.spacing[2], width: "100%" },
  composerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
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
