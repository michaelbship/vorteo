import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { InstructionRequestQuery } from "@getpaseo/protocol/instruction-requests";
import { SettingsExpansion } from "@/components/settings/settings-expansion";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import {
  foldInstructionLines,
  reviewInstructionRequest,
  type InstructionEffect,
  type InstructionRequestReview,
  type InstructionReviewLine,
} from "./instruction-diff";

export type InstructionRequest = InstructionRequestQuery["requests"][number];

type Effect = InstructionEffect;
type Counts = Pick<InstructionRequestReview, "added" | "removed" | "kept">;

const HEADLINE: Record<Effect, string> = {
  add: "wants to add instructions for all agents",
  change: "wants to change the instructions for all agents",
  remove: "wants to remove the instructions for all agents",
  none: "sent a request that changes nothing",
  stale: "asked to change the instructions for all agents",
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function changeSummary(effect: Effect, counts: Counts): string {
  if (effect === "stale")
    return counts.added
      ? "It was written before Vorteo's settings last changed. This is the text it proposed."
      : "It was written before Vorteo's settings last changed. It asked to remove them all.";
  if (effect === "none")
    return counts.kept
      ? "This text matches the instructions in effect now."
      : "No shared instructions are in effect, and this request proposes none.";
  if (effect === "add")
    return "No shared instructions are in effect today. Applying this adds the text below.";
  if (effect === "remove")
    return `Applying this removes all ${plural(counts.removed, "line")} below. No shared instructions would remain.`;
  const parts = [
    counts.added ? `adds ${plural(counts.added, "line")}` : null,
    counts.removed ? `removes ${plural(counts.removed, "line")}` : null,
  ].filter(Boolean);
  const kept = counts.kept === 1 ? "1 line stays" : `${counts.kept} lines stay`;
  return `Applying this ${parts.join(" and ")}. ${kept} the same.`;
}

const DOCUMENT: Record<Effect, { title: string; badge: string; quiet: boolean }> = {
  add: { title: "Proposed by the agent", badge: "Not in effect", quiet: false },
  change: {
    title: "Proposed by the agent: the instructions after this change",
    badge: "Not in effect",
    quiet: false,
  },
  remove: { title: "Current instructions", badge: "In effect now", quiet: true },
  none: { title: "Current instructions", badge: "In effect now", quiet: true },
  stale: { title: "Proposed instructions", badge: "Cannot be applied", quiet: true },
};

/** Who is given what once the request is applied. Removed lines are named only when shown. */
function outcome(effect: Effect, counts: Counts): string {
  if (effect === "none") return "Nothing changes for any agent.";
  if (effect === "remove")
    return "Agents in this installation are no longer given any shared instructions.";
  return counts.removed
    ? "Every agent in this installation is given the text above, without the removed lines."
    : "Every agent in this installation is given exactly the text above.";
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
  const review = useMemo(
    () => reviewInstructionRequest(request, current, stale),
    [request, current, stale],
  );
  const { effect, lines } = review;
  // The source comes from the submitting credential, never from agent-written text.
  const fromDev = review.untrusted;
  const sent = sentAt(request.createdAt);
  const lead = <RequestLead request={request} effect={effect} fromDev={fromDev} stale={stale} />;
  const body = (
    <>
      {stale ? (
        <Alert
          size="sm"
          variant="warning"
          testID={`instruction-${request.id}-stale`}
          description="Vorteo's settings changed after this request was written, so it can no longer be applied. Reject it; the agent can send a new one."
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

      {review.hidden ? (
        <Alert
          size="sm"
          variant="error"
          testID={`instruction-${request.id}-hidden`}
          title="This request contains hidden characters"
          description={`${plural(review.hidden, "character")} that would not show on screen ${review.hidden === 1 ? "is" : "are"} written out below in brackets, such as [U+200B]. Reject the request unless you expect them.`}
        />
      ) : null}

      <Section title="Who is asking">
        <Fact
          label="Sent from"
          testID={`instruction-${request.id}-source`}
          value={fromDev ? "Dev" : "Host"}
          note={fromDev ? "Confirmed by Vorteo. Not trusted." : "Confirmed by Vorteo"}
        />
        <Fact
          label="Calls itself"
          value={review.requester}
          note="Typed by the agent. Vorteo cannot confirm it."
          testID={`instruction-${request.id}-requester`}
        />
        {sent ? <Fact label="Sent" value={sent} /> : null}
      </Section>

      <Section title="Why, in the agent's words">
        <View style={styles.quote}>
          <Text selectable style={styles.quoteText} testID={`instruction-${request.id}-reason`}>
            {review.reason}
          </Text>
        </View>
      </Section>

      <Section title={stale ? "What it asked for" : "What it changes"}>
        <Text style={styles.text}>{changeSummary(effect, review)}</Text>
        {lines.length ? (
          <InstructionDocument
            requestId={request.id}
            effect={effect}
            lines={lines}
            marked={review.marked}
            proposed={!DOCUMENT[effect].quiet}
          />
        ) : null}
      </Section>

      {effect === "stale" ? null : (
        <Section title="If you apply it">
          <Bullet>{outcome(effect, review)}</Bullet>
          {effect === "none" ? null : (
            <>
              <Bullet>
                New sessions start with the change. Running sessions keep the instructions they
                have; reloading a session or restarting the daemon sends it the new text.
              </Bullet>
              <Bullet>
                Cursor, Copilot, Kimi, Kiro and other ACP sessions always keep the instructions they
                started with.
              </Bullet>
              <Bullet>
                {effect === "remove"
                  ? "You can add instructions again later in Agent tools, under System prompt."
                  : "You can edit or clear it later in Agent tools, under System prompt."}
              </Bullet>
            </>
          )}
        </Section>
      )}
      {children}
    </>
  );
  // A request the owner can still apply is framed as a decision waiting on them, not a setting;
  // it leaves the page once decided. A stale one can only be rejected and keeps a plain frame.
  if (!stale)
    return (
      <View testID={`instruction-${request.id}`} style={divided && styles.dividedSpace}>
        <WaitingNotice testID={`instruction-${request.id}-waiting`}>
          <View style={styles.review}>
            <Text style={styles.text}>
              This is a request from an agent, not a setting. Nothing changes until you apply or
              reject it, and then it leaves this page.
            </Text>
            {lead}
            {body}
          </View>
        </WaitingNotice>
      </View>
    );
  return (
    <View testID={`instruction-${request.id}`} style={[styles.review, divided && styles.divided]}>
      {lead}
      {body}
    </View>
  );
}

/** What is asked, by whom in Vorteo's words, and which setting it touches. */
function RequestLead({
  request,
  effect,
  fromDev,
  stale,
}: {
  request: InstructionRequest;
  effect: Effect;
  fromDev: boolean;
  stale: boolean;
}) {
  return (
    <View style={styles.lead}>
      <View style={styles.headline}>
        <Text
          style={[settingsStyles.rowTitle, styles.headlineText]}
          accessibilityRole="header"
          testID={`instruction-${request.id}-headline`}
        >
          {`A ${fromDev ? "Dev" : "Host"} agent ${HEADLINE[effect]}`}
        </Text>
        {stale ? <StatusBadge label="Stale" variant="muted" /> : null}
      </View>
      <Text style={styles.text}>
        {stale
          ? "This is the System prompt setting under Agent tools: text that every agent is given."
          : "It would change the System prompt setting under Agent tools, the text every agent is given."}
      </Text>
    </View>
  );
}

/**
 * The amber notice Vorteo uses for what waits on the owner, framing a whole request so it reads
 * as a decision, not a setting. It is not announced as an alert: its body is a long review.
 */
function WaitingNotice({ children, testID }: { children: ReactNode; testID: string }) {
  return (
    <Alert
      variant="warning"
      announce={false}
      title="Waiting for your decision"
      testID={testID}
      description={children}
    />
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

function Fact({
  label,
  value,
  note,
  testID,
}: {
  label: string;
  value: string;
  note?: string;
  /** Names the value alone, so a test can tell it from the label and note beside it. */
  testID?: string;
}) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <View style={styles.factBody}>
        <Text selectable style={styles.factValue} testID={testID}>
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
  marked,
  proposed,
}: {
  requestId: string;
  effect: Effect;
  lines: InstructionReviewLine[];
  marked: boolean;
  /** Text that is not in effect: framed with the waiting colour, unlike the instructions in effect. */
  proposed: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const toggle = useCallback(() => setShowAll((value) => !value), []);
  // Only a marked document folds: elsewhere every line is the change, or none is.
  const rows = useMemo(
    () => foldInstructionLines(lines, showAll || !marked),
    [lines, marked, showAll],
  );
  const foldable = useMemo(
    () => marked && (showAll || rows.some((row) => "folded" in row)),
    [marked, rows, showAll],
  );
  const Frame = proposed ? ProposedFrame : SettingsExpansion;
  return (
    <Frame testID={`instruction-${requestId}-proposed`}>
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
    </Frame>
  );
}

/** The in-place expansion's shape with the waiting colour on its edge: text not in effect. */
function ProposedFrame({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View testID={testID} style={styles.proposed}>
      {children}
    </View>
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
  dividedSpace: { paddingTop: theme.spacing[4] },
  proposed: {
    borderLeftWidth: 2,
    borderColor: theme.colors.statusWarning,
    marginLeft: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[4],
  },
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
