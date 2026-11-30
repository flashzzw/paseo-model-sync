import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { ProviderRuntimeStatus } from "../../shared/rpc";
import type { SyncProvider, SyncTarget } from "../../shared/settings";
import { formatTimestamp, phaseTone } from "../format";
import { messages } from "../messages";
import { ActionButton, AlertBox, DiffChips, SourcePathsList, StatusBadge } from "./ui";

export interface ProviderCardProps {
  provider: SyncProvider;
  enabled: boolean;
  target: SyncTarget;
  dryRun: boolean;
  runtime?: ProviderRuntimeStatus;
  busy: boolean;
  actionsDisabled: boolean;
  previewPending: boolean;
  syncPending: boolean;
  compact: boolean;
  theme: PluginTheme;
  onToggle(enabled: boolean): void;
  onPreview(): void;
  onSync(): void;
}

export function ProviderCard({
  provider,
  enabled,
  target,
  dryRun,
  runtime,
  busy,
  actionsDisabled,
  previewPending,
  syncPending,
  compact,
  theme,
  onToggle,
  onPreview,
  onSync,
}: ProviderCardProps) {
  const { t, locale } = useTranslation(messages);
  const providerName = t(`providers.${provider}`);
  const targetLabel = t(`targets.${target}`);
  const phase = runtime?.phase ?? "idle";
  const badgeLabel = enabled ? t(`phases.${phase}`) : t("phases.disabled");
  const badgeTone = phaseTone(phase, enabled);

  const checkedText = formatTimestamp(runtime?.lastCheckedAt, locale) ?? t("time.never");
  const syncedText = formatTimestamp(runtime?.lastSyncedAt, locale) ?? t("time.never");
  const timestampsHint = t("providersSection.timestamps", {
    checked: checkedText,
    synced: syncedText,
  });

  const previewLabel = previewPending ? t("overview.previewing") : t("providersSection.preview");
  const syncLabel = syncPending ? t("overview.syncing") : t("providersSection.sync");
  const cardActionsDisabled = actionsDisabled || !enabled;

  return (
    <SettingsCard>
      <SettingsSwitch
        label={providerName}
        hint={enabled ? t("providersSection.targetMeta", { target: targetLabel }) : t("providersSection.disabledHint")}
        value={enabled}
        disabled={busy}
        onValueChange={onToggle}
      />

      {enabled ? (
        <>
          <SettingsRow label={t("providersSection.statusLabel")} hint={timestampsHint}>
            <StatusBadge label={badgeLabel} tone={badgeTone} theme={theme} />
          </SettingsRow>

          <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
            {runtime?.error ? (
              <AlertBox
                tone={phase === "paused" ? "warning" : "danger"}
                message={runtime.error}
                theme={theme}
              />
            ) : null}

            {runtime?.counts ? (
              <DiffChips counts={runtime.counts} theme={theme} />
            ) : runtime?.summary ? (
              <Text
                selectable
                style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}
              >
                {runtime.summary}
              </Text>
            ) : null}

            <SourcePathsList
              label={t("providersSection.sourcesLabel")}
              paths={runtime?.sources ?? []}
              emptyLabel={t("providersSection.noSources")}
              theme={theme}
            />

            <View style={{ gap: 6, paddingTop: 2 }}>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <ActionButton
                  icon="eye"
                  label={previewLabel}
                  variant="secondary"
                  compact={compact}
                  disabled={cardActionsDisabled}
                  busy={previewPending}
                  accessibilityLabel={t("a11y.providerAction", {
                    action: previewLabel,
                    provider: providerName,
                  })}
                  onPress={onPreview}
                  theme={theme}
                />
                <ActionButton
                  icon="refresh-cw"
                  label={syncLabel}
                  variant={dryRun ? "secondary" : "primary"}
                  compact={compact}
                  disabled={cardActionsDisabled || dryRun}
                  busy={syncPending}
                  accessibilityLabel={t("a11y.providerAction", {
                    action: syncLabel,
                    provider: providerName,
                  })}
                  onPress={onSync}
                  theme={theme}
                />
              </View>
              {dryRun ? (
                <Text
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 12,
                    lineHeight: 18,
                  }}
                >
                  {t("providersSection.previewOnlySyncHint")}
                </Text>
              ) : null}
            </View>
          </View>
        </>
      ) : null}
    </SettingsCard>
  );
}
