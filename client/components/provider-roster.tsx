import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsCard } from "@getpaseo/plugin/client/ui";
import { Fragment, useMemo, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import type { SyncProvider } from "../../shared/settings";
import { formatSourceFormatLabel, type TranslateFn } from "../diagnostics";
import { describeProviderOutcome, formatRefreshInterval } from "../format";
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

function describeRowSubtitle(
  row: ProviderRowViewModel,
  catalogLoading: boolean,
  t: TranslateFn,
): string {
  const modelCount = row.catalog?.effectiveModels.length ?? 0;
  const countText = catalogLoading ? "…" : t("roster.modelsCount", { count: modelCount });

  if (row.effectiveStrategy === "file-sync") {
    const formatLabel = row.effectiveSourceFormat
      ? formatSourceFormatLabel(row.effectiveSourceFormat, t)
      : t("strategies.file-sync");
    return `${formatLabel} · ${countText}`;
  }

  if (row.effectiveStrategy === "discovery-refresh") {
    const parts: string[] = [];
    const intervalLabel =
      row.effectiveRefreshIntervalSec > 0
        ? formatRefreshInterval(row.effectiveRefreshIntervalSec, t)
        : t("intervals.shortOff");
    parts.push(intervalLabel);
    if (row.status.watchPaths.length > 0) {
      parts.push(t("intervals.shortWatch", { count: row.status.watchPaths.length }));
    }
    parts.push(countText);
    return parts.join(" · ");
  }

  return `${t("roster.inspectOnlyTag")} · ${countText}`;
}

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
          const subtitle = describeRowSubtitle(row, catalogLoading, translate);
          const outcome = row.operation ? describeProviderOutcome(row.operation) : undefined;
          const opOk = row.operation?.result.status === "ok" ? row.operation.result : undefined;
          const rowSaving = savingProviderId === row.provider;
          const showToggle =
            row.group === "fileSync" || row.group === "discoveryRefresh";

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
                      {row.effectiveStaticOverrideMasking ? (
                        <Badge label={t("roster.staticOverrideTag")} tone="warning" theme={theme} />
                      ) : null}
                      {row.effectiveStrategy === "file-sync" &&
                      row.status.sourceOrigin === "unresolved" &&
                      !row.status.disabledInPaseo ? (
                        <Badge label={t("roster.needsSetupTag")} tone="warning" theme={theme} />
                      ) : null}
                      {row.effectiveDefaultModeId && !row.status.disabledInPaseo ? (
                        <Badge
                          label={t("roster.customModeTag", {
                            mode:
                              row.status.modes?.find((m) => m.id === row.effectiveDefaultModeId)
                                ?.label ?? row.effectiveDefaultModeId,
                          })}
                          tone="accent"
                          theme={theme}
                        />
                      ) : null}
                      {row.effectiveCustomModels.length > 0 && !row.status.disabledInPaseo ? (
                        <Badge
                          label={t("roster.customModelsTag", {
                            count: row.effectiveCustomModels.length,
                          })}
                          tone="accent"
                          theme={theme}
                        />
                      ) : null}
                      {row.effectiveExcludedModels.length > 0 && !row.status.disabledInPaseo ? (
                        <Badge
                          label={t("roster.hiddenModelsTag", {
                            count: row.effectiveExcludedModels.length,
                          })}
                          tone="muted"
                          theme={theme}
                        />
                      ) : null}
                      {row.manualCatalogDrift.hasDrift && !row.status.disabledInPaseo ? (
                        <Badge
                          label={t("roster.manualDriftTag")}
                          tone="warning"
                          theme={theme}
                        />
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
                        {subtitle}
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
                  {showToggle ? (
                    <Switch
                      accessibilityLabel={t("a11y.toggleProvider", { provider: providerName })}
                      value={row.effectiveEnabled}
                      disabled={settingsBusy || rowSaving}
                      onValueChange={(nextEnabled) => onToggle(row.provider, nextEnabled)}
                    />
                  ) : row.group === "inspectOnly" ? (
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
  const filteredFileSync = useMemo(
    () => (showSearch ? filterRosterRows(roster.fileSync, query, translate) : roster.fileSync),
    [roster.fileSync, query, showSearch, translate],
  );
  const filteredDiscovery = useMemo(
    () =>
      showSearch
        ? filterRosterRows(roster.discoveryRefresh, query, translate)
        : roster.discoveryRefresh,
    [roster.discoveryRefresh, query, showSearch, translate],
  );
  const filteredInspectOnly = useMemo(
    () => (showSearch ? filterRosterRows(roster.inspectOnly, query, translate) : roster.inspectOnly),
    [roster.inspectOnly, query, showSearch, translate],
  );
  const filteredDisabled = useMemo(
    () =>
      showSearch
        ? filterRosterRows(roster.disabledInPaseo, query, translate)
        : roster.disabledInPaseo,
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

  const totalMatches =
    filteredFileSync.length +
    filteredDiscovery.length +
    filteredInspectOnly.length +
    filteredDisabled.length;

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
            title={t("roster.groupFileSync")}
            rows={filteredFileSync}
            catalogLoading={catalogLoading}
            savingProviderId={savingProviderId}
            settingsBusy={settingsBusy}
            onOpen={onOpenProvider}
            onToggle={onToggleProvider}
            theme={theme}
          />
          <RosterGroup
            title={t("roster.groupDiscoveryRefresh")}
            rows={filteredDiscovery}
            catalogLoading={catalogLoading}
            savingProviderId={savingProviderId}
            settingsBusy={settingsBusy}
            onOpen={onOpenProvider}
            onToggle={onToggleProvider}
            theme={theme}
          />
          <RosterGroup
            title={t("roster.groupInspectOnly")}
            rows={filteredInspectOnly}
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
