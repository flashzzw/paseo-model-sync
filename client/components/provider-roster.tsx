import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsCard } from "@getpaseo/plugin/client/ui";
import { Fragment, useMemo, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { SyncProvider } from "../../shared/settings";
import { formatSourceFormatLabel, type TranslateFn } from "../diagnostics";
import { describeProviderOutcome } from "../format";
import { messages } from "../messages";
import {
  filterRosterRows,
  resolveProviderLabel,
  type PendingBatchPreview,
  type ProviderRowViewModel,
  type WorkspaceRoster,
} from "../workspace-state";
import { ActionButton, Badge, DiffChips, EmptyPanel, SearchField, StatusDot } from "./ui";

const ROSTER_SEARCH_THRESHOLD = 6;

function RosterGroup({
  title,
  rows,
  catalogLoading,
  savingProviderId,
  settingsBusy,
  onOpen,
  onToggle,
  theme,
}: {
  title: string;
  rows: readonly ProviderRowViewModel[];
  catalogLoading: boolean;
  savingProviderId: SyncProvider | null;
  settingsBusy: boolean;
  onOpen: (provider: SyncProvider) => void;
  onToggle: (provider: SyncProvider, enabled: boolean) => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;
  if (rows.length === 0) return null;

  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 12,
          fontWeight: "600",
          lineHeight: 16,
          paddingHorizontal: 2,
        }}
      >
        {title} ({rows.length})
      </Text>
      <SettingsCard>
        {rows.map((row, index) => {
          const providerName = resolveProviderLabel(row.status, translate);
          const formatLabel = row.effectiveSourceFormat
            ? formatSourceFormatLabel(row.effectiveSourceFormat, translate)
            : t("roster.catalogOnlyTag");
          const modelCount = row.catalog?.effectiveModels.length ?? 0;
          const outcome = row.operation ? describeProviderOutcome(row.operation) : undefined;
          const opOk = row.operation?.result.status === "ok" ? row.operation.result : undefined;
          const rowSaving = savingProviderId === row.provider;

          return (
            <Fragment key={row.provider}>
              {index > 0 ? <View style={{ height: 1, backgroundColor: theme.colors.border }} /> : null}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 14,
                  paddingVertical: 11,
                  gap: 10,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("a11y.openProvider", { provider: providerName })}
                  onPress={() => onOpen(row.provider)}
                  style={({ pressed }) => ({
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    minWidth: 0,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <StatusDot tone={row.dotTone} size={8} theme={theme} />
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: row.status.disabledInPaseo
                            ? theme.colors.foregroundMuted
                            : theme.colors.foreground,
                          fontSize: 14,
                          fontWeight: "600",
                          lineHeight: 19,
                        }}
                      >
                        {providerName}
                      </Text>
                      {providerName.toLowerCase() !== row.provider.toLowerCase() ? (
                        <Badge label={row.provider} mono theme={theme} />
                      ) : null}
                      {!row.status.availableInPaseo && !row.status.disabledInPaseo ? (
                        <Badge label={t("roster.unavailableTag")} tone="muted" theme={theme} />
                      ) : null}
                      {row.status.disabledInPaseo ? (
                        <Badge label={t("roster.disabledInPaseoTag")} tone="warning" theme={theme} />
                      ) : null}
                      {row.status.sourceOrigin === "unresolved" && !row.status.disabledInPaseo ? (
                        <Badge label={t("roster.needsSetupTag")} tone="warning" theme={theme} />
                      ) : null}
                    </View>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: theme.colors.foregroundMuted,
                          fontSize: 12,
                          lineHeight: 16,
                        }}
                      >
                        {formatLabel}
                        {" · "}
                        {catalogLoading ? "…" : t("roster.modelsCount", { count: modelCount })}
                      </Text>
                      {outcome ? (
                        <Badge label={t(`results.${outcome.key}`)} tone={outcome.tone} theme={theme} />
                      ) : null}
                      {opOk && (opOk.counts.added > 0 || opOk.counts.changed > 0 || opOk.counts.removed > 0) ? (
                        <DiffChips counts={opOk.counts} compact theme={theme} />
                      ) : null}
                    </View>
                  </View>
                </Pressable>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {row.group === "syncable" ? (
                    <Switch
                      accessibilityLabel={t("a11y.toggleProvider", { provider: providerName })}
                      value={row.effectiveEnabled}
                      disabled={settingsBusy || rowSaving}
                      onValueChange={(nextEnabled) => onToggle(row.provider, nextEnabled)}
                    />
                  ) : row.group === "catalogOnly" ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      {t("roster.configureCue")}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("a11y.openProvider", { provider: providerName })}
                    onPress={() => onOpen(row.provider)}
                    style={{ padding: 2 }}
                  >
                    <Icon name="chevron-right" size={16} color={theme.colors.foregroundMuted} />
                  </Pressable>
                </View>
              </View>
            </Fragment>
          );
        })}
      </SettingsCard>
    </View>
  );
}

export function ProviderRoster({
  roster,
  pendingBatch,
  catalogLoading,
  savingProviderId,
  settingsBusy,
  syncPending,
  onOpenProvider,
  onToggleProvider,
  onApplyPendingBatch,
  onDismissPendingBatch,
  onRefresh,
  theme,
}: {
  roster: WorkspaceRoster;
  pendingBatch: PendingBatchPreview | null;
  catalogLoading: boolean;
  savingProviderId: SyncProvider | null;
  settingsBusy: boolean;
  syncPending: boolean;
  onOpenProvider: (provider: SyncProvider) => void;
  onToggleProvider: (provider: SyncProvider, enabled: boolean) => void;
  onApplyPendingBatch: () => void;
  onDismissPendingBatch: () => void;
  onRefresh: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;
  const [query, setQuery] = useState("");

  const showSearch = roster.all.length >= ROSTER_SEARCH_THRESHOLD;
  const filteredSyncable = useMemo(
    () => (showSearch ? filterRosterRows(roster.syncable, query, translate) : roster.syncable),
    [roster.syncable, query, showSearch, translate],
  );
  const filteredCatalogOnly = useMemo(
    () => (showSearch ? filterRosterRows(roster.catalogOnly, query, translate) : roster.catalogOnly),
    [roster.catalogOnly, query, showSearch, translate],
  );
  const filteredDisabled = useMemo(
    () => (showSearch ? filterRosterRows(roster.disabledInPaseo, query, translate) : roster.disabledInPaseo),
    [roster.disabledInPaseo, query, showSearch, translate],
  );

  if (roster.all.length === 0) {
    return (
      <EmptyPanel
        icon="server"
        title={t("roster.emptyTitle")}
        hint={t("roster.emptyHint")}
        action={{ label: t("overview.refresh"), icon: "refresh-cw", onPress: onRefresh }}
        theme={theme}
      />
    );
  }

  const totalMatches = filteredSyncable.length + filteredCatalogOnly.length + filteredDisabled.length;

  return (
    <View style={{ gap: 14 }}>
      {pendingBatch ? (
        <View
          style={{
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.surface1,
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <View style={{ flex: 1, gap: 6, minWidth: 180 }}>
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: 13,
                  fontWeight: "600",
                  lineHeight: 18,
                }}
              >
                {t("overview.pendingBatchTitle", { count: pendingBatch.providers.length })}
              </Text>
              <DiffChips
                counts={{
                  added: pendingBatch.added,
                  changed: pendingBatch.changed,
                  removed: pendingBatch.removed,
                  unchanged: 0,
                }}
                compact
                theme={theme}
              />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <ActionButton
                icon="check"
                label={syncPending ? t("overview.syncing") : t("overview.applyPendingAll")}
                variant="primary"
                compact
                busy={syncPending}
                disabled={syncPending || settingsBusy}
                onPress={onApplyPendingBatch}
                theme={theme}
              />
              <ActionButton
                variant="ghost"
                icon="x"
                label={t("results.dismiss")}
                onPress={onDismissPendingBatch}
                theme={theme}
              />
            </View>
          </View>
        </View>
      ) : null}

      {showSearch ? (
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t("roster.searchPlaceholder")}
          clearLabel={t("catalog.clearSearch")}
          theme={theme}
        />
      ) : null}

      {totalMatches === 0 ? (
        <View
          style={{
            paddingVertical: 20,
            paddingHorizontal: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            alignItems: "center",
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
            {t("roster.noMatches", { query: query.trim() })}
          </Text>
        </View>
      ) : (
        <View style={{ gap: 14 }}>
          <RosterGroup
            title={t("roster.groupSyncable")}
            rows={filteredSyncable}
            catalogLoading={catalogLoading}
            savingProviderId={savingProviderId}
            settingsBusy={settingsBusy}
            onOpen={onOpenProvider}
            onToggle={onToggleProvider}
            theme={theme}
          />
          <RosterGroup
            title={t("roster.groupCatalogOnly")}
            rows={filteredCatalogOnly}
            catalogLoading={catalogLoading}
            savingProviderId={savingProviderId}
            settingsBusy={settingsBusy}
            onOpen={onOpenProvider}
            onToggle={onToggleProvider}
            theme={theme}
          />
          <RosterGroup
            title={t("roster.groupDisabledInPaseo")}
            rows={filteredDisabled}
            catalogLoading={catalogLoading}
            savingProviderId={savingProviderId}
            settingsBusy={settingsBusy}
            onOpen={onOpenProvider}
            onToggle={onToggleProvider}
            theme={theme}
          />
        </View>
      )}
    </View>
  );
}
