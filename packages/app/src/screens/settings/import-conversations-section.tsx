import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useOpenImportConversations } from "@/components/import-conversations/host";

/** Settings' way into the Bring in conversations sheet; the sheet itself does the work. */
export function ImportConversationsSection() {
  const { t } = useTranslation();
  const importConversations = useOpenImportConversations();
  return (
    <SettingsSection title={t("importConversations.title")}>
      <SettingsCard>
        <SettingsRow
          label={t("settings.importConversations.label")}
          hint={t("settings.importConversations.hint")}
        >
          <Button onPress={importConversations.open} testID="settings-import-conversations">
            {t("settings.importConversations.action")}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
