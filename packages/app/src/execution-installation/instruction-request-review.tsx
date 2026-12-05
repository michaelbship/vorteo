import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { InstructionRequestQuery } from "@getpaseo/protocol/instruction-requests";
import { SettingsExpansion } from "@/components/settings/settings-expansion";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import { reviewInstructionLines, type InstructionReviewLine } from "./instruction-diff";

export type InstructionRequest = InstructionRequestQuery["requests"][number];

/**
 * What applying the request does to the shared instructions as a whole. A stale request was
 * written against text that has since changed, so it is shown as what it proposed, not as a
 * change to the instructions in effect now.
 */
type Effect = "add" | "change" | "remove" | "stale";

interface Counts {
  added: number;
  removed: number;
  kept: number;
}

function countLines(lines: InstructionReviewLine[]): Counts {
  const counts = { added: 0, removed: 0, kept: 0 };
  for (const line of lines) {
    if (line.kind === "added") counts.added++;
    else if (line.kind === "removed") counts.removed++;
    else counts.kept++;
  }
  return counts;
}

function effectOf(counts: Counts): Effect {
  if (counts.kept === 0 && counts.removed === 0) return "add";
  if (counts.kept === 0 && counts.added === 0) return "remove";
  return "change";
}

const HEADLINE: Record<Effect, string> = {
  add: "wants to add instructions for all agents",
  change: "wants to change the instructions for all agents",
  remove: "wants to remove the instructions for all agents",
  stale: "asked to change the instructions for all agents",
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function changeSummary(effect: Effect, counts: Counts): string {
  if (effect === "stale")
    return counts.added
      ? "It was written for instructions that have since changed. This is the text it proposed."
      : "It was written for instructions that have since changed. It asked to remove them all.";
  if (effect === "add")
    return "No shared instructions are in effect today. Applying this adds the text below.";
  if (effect === "remove")
    return `Applying this removes all ${plural(counts.removed, "line")} below. No shared instructions would remain.`;
  const parts = [
    counts.added ? `adds ${plural(counts.added, "line")}` : null,
    counts.removed ? `removes ${plural(counts.removed, "line")}` : null,
  ].filter(Boolean);
  if (!parts.length) return "This text matches the instructions in effect now.";
  const kept = counts.kept === 1 ? "1 line stays" : `${counts.kept} lines stay`;
  return `Applying this ${parts.join(" and ")}. ${kept} the same.`;
}

const DOCUMENT: Record<Effect, { title: string; badge: string; quiet: boolean }> = {
  add: { title: "Proposed instructions", badge: "Not in effect", quiet: false },
  change: { title: "Instructions after this change", badge: "Not in effect", quiet: false },
  remove: { title: "Current instructions", badge: "In effect now", quiet: true },
  stale: { title: "Proposed instructions", badge: "Cannot be applied", quiet: true },
};

/** Vorteo's account of applying, in the order an owner asks: who gets it, when, and how to undo. */
const OUTCOME: Record<Exclude<Effect, "stale">, [string, string]> = {
  add: [
    "Every agent in this installation is given exactly the text above.",
    "You can edit or clear it later in Agent tools, under System prompt.",
  ],
  change: [
    "Every agent in this installation is given the text above, without the removed lines.",
    "You can edit or clear it later in Agent tools, under System prompt.",
  ],
  remove: [
    "Agents in this installation are no longer given any shared instructions.",
    "You can add instructions again later in Agent tools, under System prompt.",
  ],
};

/** Unchanged lines kept around each change when the rest of a long run folds away. */
const CONTEXT = 2;
/** Runs of unchanged lines at least this long fold. */
const FOLD_FROM = CONTEXT * 2 + 3;

type Row = { line: InstructionReviewLine; key: number } | { folded: number; key: number };

/** The lines to draw: every change, and unchanged lines near one unless all are shown. */
function documentRows(lines: InstructionReviewLine[], showAll: boolean): Row[] {
  const rows: Row[] = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index].kind !== "same") {
      rows.push({ line: lines[index], key: index });
      index++;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].kind === "same") end++;
    const length = end - index;
    if (showAll || length < FOLD_FROM) {
      for (let at = index; at < end; at++) rows.push({ line: lines[at], key: at });
    } else {
      // A run at either edge of the document has a change on one side only.
      const before = index === 0 ? 0 : CONTEXT;
      const after = end === lines.length ? 0 : CONTEXT;
      for (let at = index; at < index + before; at++) rows.push({ line: lines[at], key: at });
      rows.push({ folded: length - before - after, key: index + before });
      for (let at = end - after; at < end; at++) rows.push({ line: lines[at], key: at });
    }
    index = end;
  }
  return rows;
}

function sentAt(createdAt: string): string | null {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * One agent-proposed change to the shared agent instructions, laid out in the order the owner
 * decides: what is asked, who asks, why, what changes, and what applying does. Vorteo's own
 * statements are plain text; everything the agent wrote sits behind a rule or in the document
 * block, so the agent's words never read as the app's.
 */
export function InstructionRequestReview({
  request,
  current,
  stale,
  divided = false,
  children,
}: {
  request: InstructionRequest;
  current: string;
  /** Written against older instructions: the coordinator would refuse to apply it. */
  stale: boolean;
  /** Follows another request in the same card. */
  divided?: boolean;
  /** The request's actions, which belong to the panel that can decide it. */
  children: ReactNode;
}) {
  const lines = useMemo(
    () => reviewInstructionLines(stale ? "" : current, request.appendSystemPrompt),
    [current, request.appendSystemPrompt, stale],
  );
  const counts = useMemo(() => countLines(lines), [lines]);
  const effect = stale ? "stale" : effectOf(counts);
  // The source comes from the submitting credential, never from agent-written text.
  const fromDev = request.environment === "container";
  const sent = sentAt(request.createdAt);
  return (
    <View testID={`instruction-${request.id}`} style={[styles.review, divided && styles.divided]}>
      <View style={styles.lead}>
        <View style={styles.headline}>
          <Text style={[settingsStyles.rowTitle, styles.headlineText]} accessibilityRole="header">
            {`A ${fromDev ? "Dev" : "Host"} agent ${HEADLINE[effect]}`}
          </Text>
          {stale ? <StatusBadge label="Stale" variant="muted" /> : null}
        </View>
        <Text style={styles.text}>
          This is the System prompt setting under Agent tools: text that every agent is given.
          {stale ? "" : " Nothing changes until you apply this request."}
        </Text>
      </View>
      {stale ? (
        <Alert
          size="sm"
          variant="warning"
          testID={`instruction-${request.id}-stale`}
          description="Instructions changed after this request, so it can no longer be applied. Reject it; the agent can send a new one."
        />
      ) : null}
      {fromDev && !stale ? (
        <Alert
          size="sm"
          variant="error"
          title="Sent from Dev, which is not trusted"
          description="Dev agents can be misled by the code and pages they read. Check every line before you apply this."
        />
      ) : null}

      <Section title="Who is asking">
        <Fact
          label="Sent from"
          value={fromDev ? "Dev" : "Host"}
          note={fromDev ? "Confirmed by Vorteo. Not trusted." : "Confirmed by Vorteo"}
        />
        <Fact
          label="Calls itself"
          value={request.requester}
          note="Typed by the agent. Vorteo cannot confirm it."
        />
        {sent ? <Fact label="Sent" value={sent} /> : null}
      </Section>

      <Section title="Why, in the agent's words">
        <View style={styles.quote}>
          <Text selectable style={styles.quoteText}>
            {request.reason}
          </Text>
        </View>
      </Section>

      <Section title={stale ? "What it asked for" : "What it changes"}>
        <Text style={styles.text}>{changeSummary(effect, counts)}</Text>
        {lines.length ? (
          <InstructionDocument requestId={request.id} effect={effect} lines={lines} />
        ) : null}
      </Section>

      {effect === "stale" ? null : (
        <Section title="If you apply it">
          <Bullet>{OUTCOME[effect][0]}</Bullet>
          <Bullet>
            New sessions start with the change. Running Cursor, Copilot, Kimi and Kiro sessions keep
            the instructions they started with.
          </Bullet>
          <Bullet>{OUTCOME[effect][1]}</Bullet>
        </Section>
      )}
      {children}
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <View style={styles.factBody}>
        <Text selectable style={styles.factValue}>
          {value}
        </Text>
        {note ? <Text style={styles.text}>{note}</Text> : null}
      </View>
    </View>
  );
}

function Bullet({ children }: { children: ReactNode }) {
  return (
    <View style={styles.bullet}>
      <Text style={styles.text}>•</Text>
      <Text style={[styles.text, styles.bulletText]}>{children}</Text>
    </View>
  );
}

/** The instructions as one document, read once, with any changes marked where they fall. */
function InstructionDocument({
  requestId,
  effect,
  lines,
}: {
  requestId: string;
  effect: Effect;
  lines: InstructionReviewLine[];
}) {
  const [showAll, setShowAll] = useState(false);
  const toggle = useCallback(() => setShowAll((value) => !value), []);
  const rows = useMemo(() => documentRows(lines, showAll), [lines, showAll]);
  const foldable = useMemo(() => showAll || rows.some((row) => "folded" in row), [rows, showAll]);
  // Marks only help when kept and changed lines mix; alone they read as part of the text.
  const marked = effect === "change";
  return (
    <SettingsExpansion testID={`instruction-${requestId}-proposed`}>
      <View style={styles.document}>
        <View style={styles.documentHeader}>
          <Text style={styles.documentTitle}>{DOCUMENT[effect].title}</Text>
          <StatusBadge
            size="xs"
            label={DOCUMENT[effect].badge}
            variant={DOCUMENT[effect].quiet ? "muted" : "warning"}
          />
        </View>
        {marked ? (
          <View style={styles.legend} testID={`instruction-${requestId}-legend`}>
            <Text style={[styles.legendItem, styles.added]}>+ Added</Text>
            <Text style={[styles.legendItem, styles.removed]}>− Removed</Text>
            <Text style={styles.text}>Unmarked lines stay the same</Text>
          </View>
        ) : null}
        <View testID={`instruction-${requestId}-changes`}>
          {rows.map((row) =>
            "folded" in row ? (
              <View key={row.key} style={[styles.line, styles.lineMarked, styles.folded]}>
                <Text style={styles.mark} />
                <Text style={[styles.text, styles.lineText]}>
                  {`${plural(row.folded, "unchanged line")} not shown`}
                </Text>
              </View>
            ) : (
              <DocumentLine key={row.key} line={row.line} marked={marked} />
            ),
          )}
        </View>
        {foldable ? (
          <View style={styles.documentFooter}>
            <Button variant="ghost" size="sm" onPress={toggle}>
              {showAll ? "Show changes only" : "Show all lines"}
            </Button>
          </View>
        ) : null}
      </View>
    </SettingsExpansion>
  );
}

const MARK = { added: "+", removed: "−", same: "" } as const;
const SPOKEN = { added: "Added: ", removed: "Removed: ", same: "" } as const;

function DocumentLine({ line, marked }: { line: InstructionReviewLine; marked: boolean }) {
  const changed = marked && line.kind !== "same";
  const tone = changed && (line.kind === "added" ? styles.added : styles.removed);
  return (
    <View
      style={[
        styles.line,
        marked && styles.lineMarked,
        changed && (line.kind === "added" ? styles.lineAdded : styles.lineRemoved),
      ]}
      accessible={changed}
      accessibilityLabel={changed ? `${SPOKEN[line.kind]}${line.text}` : undefined}
    >
      {marked ? <Text style={[styles.mark, tone]}>{MARK[line.kind]}</Text> : null}
      <Text selectable style={[styles.lineText, tone]}>
        {/* An empty line keeps its height, so blank lines in the text stay visible. */}
        {line.text || " "}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  review: { gap: theme.spacing[4] },
  divided: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[4],
  },
  lead: { gap: theme.spacing[1] },
  headline: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  headlineText: { flexShrink: 1 },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  section: { gap: theme.spacing[2] },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  documentTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  fact: { flexDirection: "row", alignItems: "baseline", gap: theme.spacing[3] },
  factLabel: {
    width: theme.spacing[24],
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  factBody: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: theme.spacing[2],
  },
  factValue: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.border,
    marginLeft: theme.spacing[2],
    paddingLeft: theme.spacing[3],
  },
  quoteText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  bullet: { flexDirection: "row", gap: theme.spacing[2] },
  bulletText: { flex: 1, minWidth: 0 },
  document: { gap: theme.spacing[2] },
  documentHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  documentFooter: { flexDirection: "row" },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
  },
  legendItem: { fontSize: theme.fontSize.sm },
  line: { flexDirection: "row", gap: theme.spacing[2] },
  // The tint reaches past the text so marks and text keep the header's rail.
  lineMarked: {
    paddingHorizontal: theme.spacing[1],
    marginHorizontal: -theme.spacing[1],
    borderRadius: theme.borderRadius.sm,
  },
  lineAdded: { backgroundColor: theme.colors.statusSuccessTint },
  lineRemoved: { backgroundColor: theme.colors.statusDangerTint },
  mark: {
    width: theme.spacing[2],
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  lineText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  folded: { paddingVertical: theme.spacing[1] },
  added: { color: theme.colors.diffAddition },
  removed: { color: theme.colors.diffDeletion },
}));
