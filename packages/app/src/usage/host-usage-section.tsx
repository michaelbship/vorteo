import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useUsageDisplay } from "./display";
import { UsageOptions } from "./options";
import { useHostUsage } from "./queries";
import { UsageSection } from "./usage-section";

/**
 * A host's usage reports and their settings, for its settings page. The settings moved here from
 * the Usage screen when the Quotas popover stopped linking to it; nothing else shows them.
 */
export function HostUsageSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { view, refresh } = useHostUsage(serverId);
  const { display } = useUsageDisplay();
  const unavailable = view.kind === "unavailable";
  const options = useMemo(
    () => (unavailable ? null : <UsageOptions display={display} serverId={serverId} />),
    [display, serverId, unavailable],
  );
  return (
    <UsageSection
      serverId={serverId}
      title={t("providerUsage.title")}
      view={view}
      display={display}
      onRefresh={refresh}
      options={options}
      testID="usage-card"
    />
  );
}
