import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  DashboardNewsletterAudience,
  DashboardNewsletterCampaign,
} from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { useRelativeTimeTick } from "@/usage/use-relative-time-tick";
import {
  defaultNewsletterCampaignKey,
  formatNewsletterClickRate,
  isNewsletterCampaignSent,
  newsletterCampaignKey,
  newsletterCampaigns,
  newsletterClickRate,
  newsletterObservationLabel,
  newsletterReportsThrough,
  newsletterStat,
  visibleNewsletterCampaigns,
  type NewsletterSource,
} from "./newsletter";
import { NewsletterGrowth } from "./newsletter-growth";

const STATS = [
  ["sent", "Sent"],
  ["delivered", "Delivered"],
  ["uniqueClicks", "Unique clicks"],
  ["totalClicks", "Total clicks"],
  ["hardBounces", "Hard bounces"],
  ["softBounces", "Soft bounces"],
  ["unsubscribes", "Unsubscribes"],
  ["complaints", "Complaints"],
  ["uniqueOpens", "Unique opens"],
] as const satisfies readonly [keyof DashboardNewsletterCampaign["stats"], string][];

function formatCount(value: number | undefined) {
  return value?.toLocaleString() ?? "Unavailable";
}

function observationLabel(at: string) {
  return new Date(at).toLocaleString();
}

function coverageLabel(observed: number, total: number) {
  return total > 0 && observed < total
    ? observed + " of " + total + " campaigns reported"
    : undefined;
}

function CampaignStats({
  campaigns,
  includeRetained = false,
}: {
  campaigns: readonly DashboardNewsletterCampaign[];
  includeRetained?: boolean;
}) {
  const rate = newsletterClickRate(campaigns, includeRetained);
  return (
    <View style={styles.stats}>
      {STATS.map(([key, label]) => {
        const { value, observed } = newsletterStat(campaigns, key, includeRetained);
        if (key === "uniqueOpens" && value === undefined) return null;
        return (
          <Stat
            key={key}
            label={label}
            value={formatCount(value)}
            detail={coverageLabel(observed, campaigns.length)}
          />
        );
      })}
      <Stat
        label="Unique click rate"
        value={formatNewsletterClickRate(rate.value)}
        detail={coverageLabel(rate.observed, campaigns.length)}
      />
    </View>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
      {detail && <Text style={styles.label}>{detail}</Text>}
    </View>
  );
}

function statusLabel(status: string) {
  return status.replaceAll("_", " ").replaceAll("-", " ");
}

function CampaignDetail({
  campaign,
  online,
  now,
}: {
  campaign: DashboardNewsletterCampaign;
  online: boolean;
  now: number;
}) {
  const campaigns = useMemo(() => [campaign], [campaign]);
  const hasStats = Object.values(campaign.stats).some((value) => value !== undefined);
  return (
    <View style={styles.section}>
      <Text style={styles.subheading}>{campaign.name}</Text>
      <Text style={styles.label}>
        {campaign.provider} · {campaign.id} · {statusLabel(campaign.status)}
      </Text>
      {campaign.sentAt && (
        <Text style={styles.label}>Sent · {observationLabel(campaign.sentAt)}</Text>
      )}
      {hasStats && (
        <Text style={styles.label}>
          {newsletterObservationLabel(
            campaign.observedAt,
            online && !campaign.statsUnavailable,
            now,
          )}
        </Text>
      )}
      {!isNewsletterCampaignSent(campaign) && (
        <Text style={styles.label}>This campaign is outside the sent totals</Text>
      )}
      {!hasStats ? (
        <Text style={styles.label}>Campaign statistics are unavailable</Text>
      ) : (
        <CampaignStats campaigns={campaigns} includeRetained />
      )}
    </View>
  );
}

function AudienceCounts({ title, counts }: { title: string; counts: Record<string, number> }) {
  const entries = Object.entries(counts).sort(([left], [right]) => left.localeCompare(right));
  return (
    <View style={styles.section}>
      <Text style={styles.subheading}>{title}</Text>
      {entries.length === 0 && <Text style={styles.label}>No counts reported</Text>}
      {entries.map(([name, count]) => (
        <View key={name} style={styles.countRow}>
          <Text style={styles.countLabel}>{name}</Text>
          <Text style={styles.label}>{count.toLocaleString()}</Text>
        </View>
      ))}
    </View>
  );
}

function NewsletterAudience({ audience }: { audience?: DashboardNewsletterAudience }) {
  if (!audience) return <Text style={styles.label}>Audience counts are unavailable</Text>;
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>Audience</Text>
      <Text style={styles.label}>
        {audience.provider} · List {audience.listId} · {observationLabel(audience.observedAt)}
      </Text>
      <Text style={styles.value}>{audience.eligible.toLocaleString()} eligible subscribers</Text>
      <AudienceCounts title="Interests" counts={audience.interests} />
      <AudienceCounts title="Signup sources" counts={audience.sources} />
    </View>
  );
}

export function NewsletterPortfolio({ source }: { source: NewsletterSource }) {
  const now = useRelativeTimeTick({ enabled: true });
  const [selection, setSelection] = useState<string | null>(null);
  const [includeUnsent, setIncludeUnsent] = useState(false);
  const toggleUnsent = useCallback(() => setIncludeUnsent((current) => !current), []);
  const { portfolio } = source;
  const campaigns = newsletterCampaigns(portfolio);
  const sent = campaigns.filter(isNewsletterCampaignSent);
  const selectedKey = selection ?? defaultNewsletterCampaignKey(portfolio, campaigns);
  const options: SelectFieldOption<string>[] = visibleNewsletterCampaigns(
    campaigns,
    selectedKey,
    includeUnsent,
  ).map((campaign) => {
    const key = newsletterCampaignKey(campaign);
    return {
      id: key,
      value: key,
      label: campaign.name,
      description: campaign.provider + " · " + statusLabel(campaign.status),
    };
  });
  const campaign = campaigns.find((entry) => newsletterCampaignKey(entry) === selectedKey);
  const discoveryAvailable = Boolean(portfolio.observedAt) || campaigns.length > 0;
  const unsentCount = campaigns.length - sent.length;
  return (
    <View style={styles.portfolio}>
      <View style={styles.section}>
        <Text style={styles.heading}>Newsletter portfolio</Text>
        <Text style={styles.label}>
          {source.label} ·{" "}
          {newsletterObservationLabel(
            newsletterReportsThrough(sent) ?? source.observedAt,
            source.online,
            now,
          )}
        </Text>
        {source.issues.map((issue) => (
          <Text key={issue} style={styles.label}>
            {issue}
          </Text>
        ))}
        <Text style={styles.subheading}>
          {discoveryAvailable ? "All sent campaigns · " + sent.length : "All sent campaigns"}
        </Text>
        {sent.length > 0 ? (
          <CampaignStats campaigns={sent} />
        ) : (
          <Text style={styles.label}>
            {discoveryAvailable
              ? "No sent campaigns reported"
              : "Sent campaign counts are unavailable"}
          </Text>
        )}
        {sent.length > 0 && (
          <Text style={styles.label}>
            Click rate divides unique clicks by deliveries for campaigns reporting both.
          </Text>
        )}
      </View>
      <View style={styles.section}>
        <Text style={styles.heading}>Campaign details</Text>
        {unsentCount > 0 && (
          <Button
            variant="ghost"
            style={styles.toggle}
            onPress={toggleUnsent}
            aria-expanded={includeUnsent}
          >
            {includeUnsent
              ? "Hide drafts and other unsent campaigns"
              : "Show drafts and other unsent campaigns"}{" "}
            ({unsentCount})
          </Button>
        )}
        <SelectField
          label="Campaign"
          value={selectedKey}
          selectedDisplay={options.find(({ value }) => value === selectedKey) ?? null}
          options={options}
          onChange={setSelection}
          placeholder="Choose a campaign"
          emptyText="No campaigns available"
          searchable
        />
        {campaign && <CampaignDetail campaign={campaign} online={source.online} now={now} />}
        {!campaign && selectedKey !== null && (
          <Text style={styles.label}>The selected campaign is unavailable in this snapshot</Text>
        )}
      </View>
      <NewsletterAudience audience={portfolio.audience} />
      <NewsletterGrowth portfolio={portfolio} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  portfolio: { gap: theme.spacing[6] },
  section: { gap: theme.spacing[2] },
  heading: { color: theme.colors.foreground, fontSize: theme.fontSize.lg },
  subheading: { color: theme.colors.foreground, fontWeight: "600" },
  label: { color: theme.colors.foregroundMuted },
  value: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontVariant: ["tabular-nums"],
  },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  stat: {
    flexGrow: 1,
    flexBasis: 130,
    padding: theme.spacing[3],
    gap: theme.spacing[1],
    borderRadius: 8,
    backgroundColor: theme.colors.surface2,
  },
  toggle: { alignSelf: "flex-start", minHeight: 44 },
  countRow: { flexDirection: "row", justifyContent: "space-between", gap: theme.spacing[2] },
  countLabel: { flexShrink: 1, color: theme.colors.foregroundMuted },
}));
