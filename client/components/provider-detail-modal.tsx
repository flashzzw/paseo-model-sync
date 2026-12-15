import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import {
  Icon,
  Modal,
  SettingsCard,
  SettingsInput,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PaseoModel } from "../../shared/model";
import type { HostPlatform, ModelsDevSearchOutput, SourceFormatDescriptor } from "../../shared/rpc";
import type { AutoSyncMode, CatalogStrategy, SourceFormatId } from "../../shared/settings";
import { formatDiagnostic, formatSourceFormatLabel, type TranslateFn } from "../diagnostics";
import {
  describeProviderOutcome,
  formatRefreshInterval,
  formatTimestamp,
  type StatusTone,
} from "../format";
import { messages } from "../messages";
import type { InspectorTab, PendingSyncConfirmation, ProviderSourcePatch } from "../use-model-sync";
import {
  canManuallyRefreshProvider,
  resolveProviderLabel,
  shouldAutoExpandSourcePanel,
  validateOverridePathHint,
  validateWatchPathsInput,
  type ProviderRowViewModel,
} from "../workspace-state";
import { CurrentCatalogView, DiffResultView } from "./model-list";
import { ActionButton, Badge, Callout, MONOSPACE_FONT, StatusDot } from "./ui";

const AUTO_VALUE = "__auto__";
const FOLLOW_GLOBAL_INTERVAL = "__global__";
const FOLLOW_BUILTIN_MODE = "__builtin__";
const FOLLOW_DEFAULT_MODEL = "__default_model__";
const REFRESH_INTERVAL_PRESETS = [0, 60, 300, 900, 1800, 3600] as const;

function isElevatedModeId(modeId: string | undefined): boolean {
  if (!modeId) return false;
  const lower = modeId.toLowerCase();
  return (
    lower.includes("bypass") ||
    lower.includes("full-access") ||
    lower.includes("full_access") ||
    lower.includes("yolo") ||
    lower.includes("dangerously")
  );
}

function SubTab({
  label,
  active,
  badgeTone,
  onPress,
  theme,
}: {
  label: string;
  active: boolean;
  badgeTone?: StatusTone;
  onPress: () => void;
  theme: PluginTheme;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 30,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: active ? theme.colors.border : "transparent",
        backgroundColor: active ? theme.colors.surface1 : "transparent",
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text
        style={{
          color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
          fontSize: 12,
          fontWeight: active ? "600" : "500",
          lineHeight: 16,
        }}
      >
        {label}
      </Text>
      {badgeTone ? <StatusDot tone={badgeTone} size={6} theme={theme} /> : null}
    </Pressable>
  );
}

function StrategyConfigBar({
  row,
  formats,
  platform,
  defaultRefreshIntervalSec,
  saving,
  disabled,
  onSaveSource,
  onResetSource,
  theme,
}: {
  row: ProviderRowViewModel;
  formats: readonly SourceFormatDescriptor[];
  platform: HostPlatform;
  defaultRefreshIntervalSec: number;
  saving: boolean;
  disabled: boolean;
  onSaveSource: (patch: ProviderSourcePatch) => Promise<boolean>;
  onResetSource: () => Promise<boolean>;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;

  const currentStrategyValue =
    row.status.strategyOrigin === "override" ||
    row.effectiveStrategy !== row.status.defaultStrategy
      ? row.effectiveStrategy
      : AUTO_VALUE;
  const currentFormatValue =
    row.status.sourceFormatOrigin === "override" && row.effectiveSourceFormat
      ? row.effectiveSourceFormat
      : AUTO_VALUE;
  const currentPathValue = row.effectiveSourcePath?.trim() ?? "";
  const currentIntervalValue =
    row.status.refreshIntervalOrigin === "override"
      ? String(row.effectiveRefreshIntervalSec)
      : FOLLOW_GLOBAL_INTERVAL;
  const currentWatchPathsText =
    row.effectiveWatchPathsOverride !== undefined
      ? row.effectiveWatchPathsOverride.join(", ")
      : "";

  const [expanded, setExpanded] = useState(shouldAutoExpandSourcePanel(row.status));
  const [draftStrategy, setDraftStrategy] = useState<string>(currentStrategyValue);
  const [draftFormat, setDraftFormat] = useState<string>(currentFormatValue);
  const [draftPath, setDraftPath] = useState(currentPathValue);
  const [draftInterval, setDraftInterval] = useState<string>(currentIntervalValue);
  const [draftWatchPaths, setDraftWatchPaths] = useState<string>(currentWatchPathsText);
  const [inputResetCount, setInputResetCount] = useState(0);

  // Sync draft state when opening a different provider or after saving/resetting.
  useEffect(() => {
    setExpanded(shouldAutoExpandSourcePanel(row.status));
    setDraftStrategy(currentStrategyValue);
    setDraftFormat(currentFormatValue);
    setDraftPath(currentPathValue);
    setDraftInterval(currentIntervalValue);
    setDraftWatchPaths(currentWatchPathsText);
    setInputResetCount((count) => count + 1);
  }, [
    row.provider,
    currentStrategyValue,
    currentFormatValue,
    currentPathValue,
    currentIntervalValue,
    currentWatchPathsText,
  ]);

  const effectiveDraftStrategy: CatalogStrategy =
    draftStrategy === AUTO_VALUE ? row.status.defaultStrategy : (draftStrategy as CatalogStrategy);

  const autoFormatId: SourceFormatId | undefined =
    row.status.sourceFormatOrigin === "auto" ? row.status.sourceFormat : undefined;
  const effectiveFormatId: SourceFormatId | undefined =
    draftFormat === AUTO_VALUE ? autoFormatId : draftFormat;
  const activeDescriptor = formats.find((item) => item.id === effectiveFormatId);
  const pathValidation =
    effectiveDraftStrategy === "file-sync"
      ? validateOverridePathHint(draftPath, activeDescriptor, platform)
      : {};

  const watchPathsValidation =
    effectiveDraftStrategy === "discovery-refresh" && draftWatchPaths.trim().length > 0
      ? validateWatchPathsInput(draftWatchPaths, platform)
      : { paths: [] as string[] };

  const extensionsText = activeDescriptor?.extensions.join(" / ") ?? ".json";
  const pathPlaceholder =
    platform === "win32"
      ? activeDescriptor?.placeholderWin32 ?? "C:\\path\\to\\models.json"
      : activeDescriptor?.placeholderPosix ?? "/path/to/models.json";
  const watchPlaceholder =
    platform === "win32"
      ? "C:\\path\\to\\settings.json, ~\\.paseo\\plugin-data\\..."
      : "/path/to/settings.json, ~/.paseo/plugin-data/...";

  const pathError =
    pathValidation.issue === "required"
      ? t("detail.sourcePathRequiredError", { extensions: extensionsText })
      : pathValidation.issue === "absolute"
        ? t("detail.sourcePathAbsoluteError")
        : pathValidation.issue === "format"
          ? t("detail.sourcePathFormatError", { extensions: extensionsText })
          : undefined;

  const watchPathsError = watchPathsValidation.invalidPath
    ? t("detail.watchPathsInvalidError", { path: watchPathsValidation.invalidPath })
    : undefined;

  const effectiveDraftPath =
    effectiveDraftStrategy === "file-sync" && effectiveFormatId ? draftPath.trim() : "";

  const strategyChanged = draftStrategy !== currentStrategyValue;
  const fileSyncChanged =
    effectiveDraftStrategy === "file-sync" &&
    (draftFormat !== currentFormatValue || effectiveDraftPath !== currentPathValue);
  const discoveryChanged =
    effectiveDraftStrategy === "discovery-refresh" &&
    (draftInterval !== currentIntervalValue || draftWatchPaths.trim() !== currentWatchPathsText);
  const draftChanged = strategyChanged || fileSyncChanged || discoveryChanged;

  const hasValidationError =
    pathValidation.issue !== undefined || watchPathsValidation.invalidPath !== undefined;

  const hasOverride =
    row.status.strategyOrigin === "override" ||
    row.status.sourceFormatOrigin === "override" ||
    Boolean(row.effectiveSourcePath) ||
    row.status.refreshIntervalOrigin === "override" ||
    row.status.watchPathsOrigin === "override";

  const strategyLabel = t(`strategies.${row.effectiveStrategy}`);
  const displayFormatLabel = row.effectiveSourceFormat
    ? formatSourceFormatLabel(row.effectiveSourceFormat, translate)
    : t("strategies.file-sync");
  const originLabel = t(`sourceOrigins.${row.status.sourceOrigin}`);
  const sourceFiles = row.status.runtime.sources;
  const activeWatchPaths = row.status.watchPaths;

  const strategyOptions = [
    {
      label: t("strategies.auto", { strategy: t(`strategies.${row.status.defaultStrategy}`) }),
      value: AUTO_VALUE,
    },
    { label: t("strategies.file-sync-option"), value: "file-sync" },
    { label: t("strategies.discovery-refresh-option"), value: "discovery-refresh" },
    { label: t("strategies.inspect-only-option"), value: "inspect-only" },
  ];

  const formatOptions = [
    { label: t("formats.auto"), value: AUTO_VALUE },
    ...formats.map((desc) => ({
      label: formatSourceFormatLabel(desc.id, translate),
      value: desc.id,
    })),
  ];

  const intervalNumbers = REFRESH_INTERVAL_PRESETS.includes(
    row.effectiveRefreshIntervalSec as (typeof REFRESH_INTERVAL_PRESETS)[number],
  )
    ? [...REFRESH_INTERVAL_PRESETS]
    : [...REFRESH_INTERVAL_PRESETS, row.effectiveRefreshIntervalSec].sort((a, b) => a - b);

  const intervalOptions = [
    {
      label: t("intervals.followGlobal", {
        interval: formatRefreshInterval(defaultRefreshIntervalSec, translate),
      }),
      value: FOLLOW_GLOBAL_INTERVAL,
    },
    ...intervalNumbers.map((seconds) => ({
      label: formatRefreshInterval(seconds, translate),
      value: String(seconds),
    })),
  ];

  function handleFormatChange(nextFormat: string) {
    setDraftFormat(nextFormat);
    const nextEffectiveFormatId = nextFormat === AUTO_VALUE ? autoFormatId : nextFormat;
    if (!nextEffectiveFormatId) {
      setDraftPath("");
      setInputResetCount((count) => count + 1);
    }
  }

  async function handleSave() {
    const patch: ProviderSourcePatch = {
      strategy: draftStrategy === AUTO_VALUE ? null : (draftStrategy as CatalogStrategy),
    };
    if (effectiveDraftStrategy === "file-sync") {
      patch.sourceFormat = draftFormat === AUTO_VALUE ? null : draftFormat;
      patch.sourcePath = effectiveFormatId ? draftPath.trim() || null : null;
    } else if (effectiveDraftStrategy === "discovery-refresh") {
      if (draftStrategy === AUTO_VALUE) {
        // Clear legacy sourceFormat/sourcePath overrides so Automatic resolves to discovery-refresh.
        patch.sourceFormat = null;
        patch.sourcePath = null;
      }
      if (draftInterval === FOLLOW_GLOBAL_INTERVAL) {
        patch.refreshIntervalSec = null;
      } else {
        const parsed = Number.parseInt(draftInterval, 10);
        if (!Number.isNaN(parsed)) {
          patch.refreshIntervalSec = parsed;
        }
      }
      if (draftWatchPaths.trim().length === 0) {
        patch.watchPaths = null;
      } else {
        patch.watchPaths = watchPathsValidation.paths;
      }
    }
    await onSaveSource(patch);
  }

  const borderWarning =
    (row.effectiveStrategy === "file-sync" && row.status.sourceOrigin === "unresolved") ||
    (row.effectiveStrategy === "discovery-refresh" && row.status.watchDiagnostic !== undefined);

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: borderWarning ? theme.colors.statusWarning : theme.colors.border,
        backgroundColor: theme.colors.surface2,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 10,
          opacity: pressed ? 0.78 : 1,
        })}
      >
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Icon
            name={row.effectiveStrategy === "discovery-refresh" ? "refresh-cw" : "file-text"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: 12,
              fontWeight: "600",
              lineHeight: 16,
            }}
          >
            {t("detail.configSummaryStrategy", { strategy: strategyLabel })}
          </Text>
          {row.effectiveStrategy === "file-sync" ? (
            <>
              <Badge label={displayFormatLabel} theme={theme} />
              <Badge
                label={originLabel}
                tone={row.status.sourceOrigin === "unresolved" ? "warning" : "muted"}
                theme={theme}
              />
              {sourceFiles.length > 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  · {t("detail.sourceSummaryFiles", { count: sourceFiles.length })}
                </Text>
              ) : null}
            </>
          ) : row.effectiveStrategy === "discovery-refresh" ? (
            <>
              <Badge
                label={formatRefreshInterval(row.effectiveRefreshIntervalSec, translate)}
                theme={theme}
              />
              {activeWatchPaths.length > 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  · {t("detail.watchSummaryFiles", { count: activeWatchPaths.length })}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
            {expanded ? t("detail.sourceCollapse") : t("detail.sourceConfigure")}
          </Text>
          <Icon
            name={expanded ? "chevron-down" : "chevron-right"}
            size={14}
            color={theme.colors.accent}
          />
        </View>
      </Pressable>

      {row.effectiveStrategy === "file-sync" && row.status.sourceDiagnostic ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: expanded ? 6 : 10 }}>
          <Callout
            tone="warning"
            message={formatDiagnostic(row.status.sourceDiagnostic, translate)}
            theme={theme}
          />
        </View>
      ) : null}

      {row.effectiveStrategy === "discovery-refresh" && row.status.watchDiagnostic ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: expanded ? 6 : 10 }}>
          <Callout
            tone="danger"
            message={formatDiagnostic(row.status.watchDiagnostic, translate)}
            theme={theme}
          />
        </View>
      ) : null}

      {expanded ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            padding: 12,
            gap: 10,
          }}
        >
          <SettingsCard>
            <SettingsSelect<string>
              label={t("detail.strategyLabel")}
              hint={t("detail.strategyHint")}
              value={draftStrategy}
              options={strategyOptions}
              disabled={saving || disabled}
              onValueChange={setDraftStrategy}
            />

            {effectiveDraftStrategy === "file-sync" ? (
              <>
                <SettingsSelect<string>
                  label={t("detail.sourceFormatLabel")}
                  hint={t("detail.sourceFormatHint")}
                  value={draftFormat}
                  options={formatOptions}
                  disabled={saving || disabled}
                  onValueChange={handleFormatChange}
                />
                {effectiveFormatId ? (
                  <SettingsInput
                    key={`source-${row.provider}-${currentPathValue}-${inputResetCount}`}
                    label={t("detail.sourcePathLabel")}
                    hint={
                      activeDescriptor && !activeDescriptor.hasDefaultPath
                        ? t("detail.sourcePathHintRequired", { extensions: extensionsText })
                        : t("detail.sourcePathHintDefault", { extensions: extensionsText })
                    }
                    initialValue={draftPath}
                    placeholder={pathPlaceholder}
                    error={pathError}
                    disabled={saving || disabled}
                    onChangeText={setDraftPath}
                  />
                ) : null}
              </>
            ) : null}

            {effectiveDraftStrategy === "discovery-refresh" ? (
              <>
                <SettingsSelect<string>
                  label={t("detail.refreshIntervalLabel")}
                  hint={t("detail.refreshIntervalHint")}
                  value={draftInterval}
                  options={intervalOptions}
                  disabled={saving || disabled}
                  onValueChange={setDraftInterval}
                />
                <SettingsInput
                  key={`watch-${row.provider}-${currentWatchPathsText}-${inputResetCount}`}
                  label={t("detail.watchPathsLabel")}
                  hint={
                    row.status.watchPathsOrigin === "default"
                      ? t("detail.watchPathsHintDefault")
                      : t("detail.watchPathsHintCustom")
                  }
                  initialValue={draftWatchPaths}
                  placeholder={watchPlaceholder}
                  error={watchPathsError}
                  disabled={saving || disabled}
                  onChangeText={setDraftWatchPaths}
                />
              </>
            ) : null}
          </SettingsCard>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ActionButton
              icon="check"
              label={saving ? t("detail.savingSource") : t("detail.saveSource")}
              variant="primary"
              compact
              disabled={saving || disabled || !draftChanged || hasValidationError}
              busy={saving}
              onPress={() => void handleSave()}
              theme={theme}
            />
            {hasOverride ? (
              <ActionButton
                icon="rotate-ccw"
                label={t("detail.resetSource")}
                variant="secondary"
                compact
                disabled={saving || disabled}
                onPress={() => void onResetSource()}
                theme={theme}
              />
            ) : null}
          </View>

          {effectiveDraftStrategy === "file-sync" ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("detail.sourceFilesTitle")}
              </Text>
              {sourceFiles.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {t("detail.noSourceFiles")}
                </Text>
              ) : (
                sourceFiles.map((path) => (
                  <Text
                    key={path}
                    selectable
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 12,
                      lineHeight: 18,
                      ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
                    }}
                  >
                    {path}
                  </Text>
                ))
              )}
            </View>
          ) : effectiveDraftStrategy === "discovery-refresh" ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {t("detail.watchPathsTitle")}
              </Text>
              {activeWatchPaths.length === 0 ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {t("detail.noWatchPaths")}
                </Text>
              ) : (
                activeWatchPaths.map((path) => (
                  <Text
                    key={path}
                    selectable
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 12,
                      lineHeight: 18,
                      ...(MONOSPACE_FONT ? { fontFamily: MONOSPACE_FONT } : {}),
                    }}
                  >
                    {path}
                  </Text>
                ))
              )}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ProviderDetailModal({
  row,
  formats,
  platform,
  autoSyncMode,
  defaultRefreshIntervalSec,
  activeTab,
  catalogLoading,
  catalogError,
  savingThisProvider,
  settingsBusy,
  operationBusy,
  previewPending,
  syncPending,
  refreshPending,
  clearingOverride,
  applyingManualEdits,
  inlineConfirm,
  inlineClearConfirm,
  locale,
  theme,
  onClose,
  onSelectTab,
  onToggleEnabled,
  onSaveSource,
  onSaveAndSync,
  onResetSource,
  onPreview,
  onSync,
  onRefresh,
  onRequestClearOverride,
  onConfirmClearOverride,
  onCancelClearOverride,
  onConfirmSync,
  onPreviewBeforeConfirm,
  onCancelConfirm,
  onRetryCatalog,
  onSaveCustomModel,
  onDeleteOrHideModel,
  onRestoreHiddenModel,
  onRestoreAllHiddenModels,
  onReapplyManualEdits,
  onSearchModelsDev,
}: {
  row: ProviderRowViewModel | undefined;
  formats: readonly SourceFormatDescriptor[];
  platform: HostPlatform;
  autoSyncMode: AutoSyncMode;
  defaultRefreshIntervalSec: number;
  activeTab: InspectorTab;
  catalogLoading: boolean;
  catalogError?: string;
  savingThisProvider: boolean;
  settingsBusy: boolean;
  operationBusy: boolean;
  previewPending: boolean;
  syncPending: boolean;
  refreshPending: boolean;
  clearingOverride: boolean;
  applyingManualEdits: boolean;
  inlineConfirm: PendingSyncConfirmation | null;
  inlineClearConfirm: boolean;
  locale: string;
  theme: PluginTheme;
  onClose: () => void;
  onSelectTab: (tab: InspectorTab) => void;
  onToggleEnabled: (enabled: boolean) => void;
  onSaveSource: (patch: ProviderSourcePatch) => Promise<boolean>;
  onSaveAndSync: (patch: ProviderSourcePatch) => Promise<boolean>;
  onResetSource: () => Promise<boolean>;
  onPreview: () => void;
  onSync: (options?: { skipConfirm?: boolean }) => void;
  onRefresh: () => void;
  onRequestClearOverride: () => void;
  onConfirmClearOverride: () => void;
  onCancelClearOverride: () => void;
  onConfirmSync: () => void;
  onPreviewBeforeConfirm: () => void;
  onCancelConfirm: () => void;
  onRetryCatalog: () => void;
  onSaveCustomModel: (model: PaseoModel, originalId?: string) => Promise<boolean>;
  onDeleteOrHideModel: (model: PaseoModel) => Promise<boolean>;
  onRestoreHiddenModel: (model: PaseoModel) => Promise<boolean>;
  onRestoreAllHiddenModels: () => Promise<boolean>;
  onReapplyManualEdits: () => Promise<boolean>;
  onSearchModelsDev: (input: {
    query?: string;
    provider?: string;
    limit?: number;
    forceRefresh?: boolean;
  }) => Promise<ModelsDevSearchOutput>;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;

  const providerName = row ? resolveProviderLabel(row.status, translate) : "";

  const isFileSync = row?.effectiveStrategy === "file-sync";
  const isDiscovery = row?.effectiveStrategy === "discovery-refresh";
  const isInspectOnly = row?.effectiveStrategy === "inspect-only";
  const isDirect = row?.status.managedByCodexDirect === true;
  const canManualRefresh = canManuallyRefreshProvider(row);
  const canToggle =
    Boolean(row) &&
    !row!.status.disabledInPaseo &&
    (isDiscovery || (isFileSync && (row!.status.syncable || row!.effectiveSourceFormat !== undefined)));

  const staticModelsCount = row
    ? row.catalog?.configured.state === "configured"
      ? row.catalog.configured.models.length
      : row.status.staticOverrideModelsCount
    : 0;
  const staticAdditionalCount = row
    ? row.catalog?.additional.state === "configured"
      ? row.catalog.additional.models.length
      : row.status.staticOverrideAdditionalCount
    : 0;

  const showRuntimeDiagnostic =
    Boolean(row) &&
    (isDirect || (row!.effectiveEnabled && !row!.status.disabledInPaseo)) &&
    row!.status.runtime.diagnostic !== undefined &&
    !(
      row!.effectiveStaticOverrideMasking &&
      row!.status.runtime.diagnostic.code === "static_override_masking"
    );

  const toggleHint = row
    ? isDiscovery
      ? [
          t("detail.enableRefreshHint"),
          t("detail.refreshTimestamps", {
            refreshed: formatTimestamp(row.status.runtime.lastRefreshedAt, locale) ?? t("time.never"),
            fetched:
              formatTimestamp(
                row.status.runtime.paseoFetchedAt ?? row.catalog?.paseoFetchedAt,
                locale,
              ) ?? t("time.never"),
          }),
          row.status.runtime.nextRefreshAt
            ? t("detail.nextRefreshMeta", {
                next: formatTimestamp(row.status.runtime.nextRefreshAt, locale) ?? t("time.never"),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : `${t("detail.enableSyncHint")} · ${t("detail.timestamps", {
          checked: formatTimestamp(row.status.runtime.lastCheckedAt, locale) ?? t("time.never"),
          synced: formatTimestamp(row.status.runtime.lastSyncedAt, locale) ?? t("time.never"),
        })}`
    : "";

  const diffTabLabel =
    isDiscovery || row?.operation?.kind === "refresh"
      ? t("catalog.tabRefresh")
      : row?.operation && !describeProviderOutcome(row.operation).isPreview
        ? t("catalog.tabLastSync")
        : t("catalog.tabDiff");

  const reportedModes = row?.status.modes ?? [];
  const builtinModeId = row?.status.builtinDefaultModeId ?? undefined;
  const builtinModeLabel =
    builtinModeId
      ? reportedModes.find((item) => item.id === builtinModeId)?.label ?? builtinModeId
      : undefined;
  const currentDefaultModeValue = row?.effectiveDefaultModeId ?? FOLLOW_BUILTIN_MODE;
  const modeOptions = [
    {
      label: builtinModeLabel
        ? t("detail.defaultModeFollowBuiltin", { mode: builtinModeLabel })
        : t("detail.defaultModeFollowBuiltinGeneric"),
      value: FOLLOW_BUILTIN_MODE,
    },
    ...reportedModes.map((mode) => ({
      label: mode.label,
      value: mode.id,
    })),
    ...(row?.effectiveDefaultModeId &&
    !reportedModes.some((mode) => mode.id === row.effectiveDefaultModeId)
      ? [
          {
            label: t("detail.defaultModeUnknownOption", { mode: row.effectiveDefaultModeId }),
            value: row.effectiveDefaultModeId,
          },
        ]
      : []),
  ];
  const selectedModeDescriptor = row?.effectiveDefaultModeId
    ? reportedModes.find((mode) => mode.id === row.effectiveDefaultModeId)
    : undefined;
  const showDefaultModeSection =
    Boolean(row) &&
    !row!.status.disabledInPaseo &&
    (reportedModes.length > 0 || Boolean(row!.effectiveDefaultModeId));

  return (
    <Modal
      open={Boolean(row)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={providerName}
    >
      <Modal.Content>
        {row ? (
          <View style={{ gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <StatusDot tone={row.dotTone} size={8} theme={theme} />
              <Badge label={row.provider} mono theme={theme} />
              {row.status.baseProvider && row.status.baseProvider !== row.provider ? (
                <Badge
                  label={t("detail.baseProvider", { base: row.status.baseProvider })}
                  theme={theme}
                />
              ) : null}
              <Badge label={row.status.managedByCodexDirect ? t("detail.codexDirectStrategy") : t(`strategies.${row.effectiveStrategy}`)} theme={theme} />
              {row.status.disabledInPaseo ? (
                <Badge label={t("roster.disabledInPaseoTag")} tone="warning" theme={theme} />
              ) : null}
              {!row.status.availableInPaseo && !row.status.disabledInPaseo ? (
                <Badge label={t("roster.unavailableTag")} theme={theme} />
              ) : null}
              {row.effectiveStaticOverrideMasking ? (
                <Badge label={t("roster.staticOverrideTag")} tone="warning" theme={theme} />
              ) : null}
              {!isInspectOnly && !row.status.disabledInPaseo ? (
                <Badge label={t(`phases.${row.status.runtime.phase}`)} tone={row.dotTone} theme={theme} />
              ) : null}
            </View>

            {row.status.disabledInPaseo ? (
              <Callout tone="warning" message={t("detail.disabledInPaseoNotice")} theme={theme} />
            ) : !row.status.availableInPaseo ? (
              <Callout message={t("detail.unavailableNotice")} theme={theme} />
            ) : null}

            {row.effectiveStaticOverrideMasking ? (
              inlineClearConfirm ? (
                <View
                  style={{
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.statusWarning,
                    backgroundColor: theme.colors.surface2,
                    padding: 12,
                    gap: 8,
                  }}
                >
                  <Text
                    style={{
                      color: theme.colors.foreground,
                      fontSize: 13,
                      fontWeight: "600",
                      lineHeight: 18,
                    }}
                  >
                    {t("detail.clearOverrideConfirmTitle")}
                  </Text>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
                    {t("detail.clearOverrideConfirmBody", { provider: providerName })}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <ActionButton
                      icon="check"
                      label={
                        clearingOverride
                          ? t("detail.clearingOverride")
                          : t("detail.clearOverrideConfirmButton")
                      }
                      variant="primary"
                      compact
                      busy={clearingOverride}
                      disabled={clearingOverride || operationBusy || settingsBusy}
                      onPress={onConfirmClearOverride}
                      theme={theme}
                    />
                    <ActionButton
                      label={t("confirm.cancel")}
                      variant="ghost"
                      compact
                      disabled={clearingOverride}
                      onPress={onCancelClearOverride}
                      theme={theme}
                    />
                  </View>
                </View>
              ) : (
                <Callout
                  tone="warning"
                  title={t("detail.staticOverrideTitle")}
                  message={t("detail.staticOverrideBody", {
                    provider: providerName,
                    models: staticModelsCount,
                    additional: staticAdditionalCount,
                  })}
                  action={{
                    label: clearingOverride
                      ? t("detail.clearingOverride")
                      : t("detail.clearOverrideAction"),
                    icon: "trash-2",
                    onPress: onRequestClearOverride,
                  }}
                  theme={theme}
                />
              )
            ) : null}

            {canToggle ? (
              <SettingsCard>
                <SettingsSwitch
                  label={isDiscovery ? t("detail.enableRefresh") : t("detail.enableSync")}
                  hint={toggleHint}
                  value={row.effectiveEnabled}
                  disabled={settingsBusy || savingThisProvider}
                  onValueChange={onToggleEnabled}
                />
              </SettingsCard>
            ) : null}

            {!row.status.managedByCodexDirect ? (
              <StrategyConfigBar
                row={row}
                formats={formats}
                platform={platform}
                defaultRefreshIntervalSec={defaultRefreshIntervalSec}
                saving={savingThisProvider}
                disabled={row.status.disabledInPaseo}
                onSaveSource={onSaveSource}
                onResetSource={onResetSource}
                theme={theme}
              />
            ) : null}

            {showDefaultModeSection ? (
              <View style={{ gap: 8 }}>
                <SettingsCard>
                  <SettingsSelect<string>
                    label={t("detail.defaultModeLabel")}
                    hint={
                      selectedModeDescriptor?.description
                        ? `${selectedModeDescriptor.description} · ${t("detail.defaultModeHint", { provider: providerName })}`
                        : t("detail.defaultModeHint", { provider: providerName })
                    }
                    value={currentDefaultModeValue}
                    options={modeOptions}
                    disabled={settingsBusy || savingThisProvider}
                    onValueChange={(next) =>
                      void onSaveSource({
                        defaultModeId: next === FOLLOW_BUILTIN_MODE ? null : next,
                      })
                    }
                  />
                </SettingsCard>
                {isElevatedModeId(row.effectiveDefaultModeId) ? (
                  <Callout
                    tone="warning"
                    message={t("detail.defaultModeElevatedWarning", { provider: providerName })}
                    theme={theme}
                  />
                ) : null}
              </View>
            ) : null}

            {isInspectOnly && !row.status.disabledInPaseo ? (
              <Callout
                message={t(row.status.managedByCodexDirect ? "detail.codexDirectCatalogHint" : "detail.inspectOnlyBanner")}
                theme={theme}
              />
            ) : null}

            {isDirect ? (
              <SettingsCard>
                <SettingsSelect
                  label={t("detail.reviewModelLabel")}
                  hint={t("detail.reviewModelHint")}
                  value={row.effectiveReviewModelId ?? FOLLOW_DEFAULT_MODEL}
                  options={[
                    { label: t("detail.reviewModelFollowDefault"), value: FOLLOW_DEFAULT_MODEL },
                    ...(row.catalog?.effectiveModels ?? []).map((model) => ({ label: model.label, value: model.id })),
                    ...(row.effectiveReviewModelId && !row.catalog?.effectiveModels.some((model) => model.id === row.effectiveReviewModelId)
                      ? [{ label: row.effectiveReviewModelId, value: row.effectiveReviewModelId }] : []),
                  ]}
                  disabled={settingsBusy || savingThisProvider || operationBusy}
                  onValueChange={(value) => {
                    void onSaveAndSync({ reviewModelId: value === FOLLOW_DEFAULT_MODEL ? null : value });
                  }}
                />
              </SettingsCard>
            ) : null}

            {showRuntimeDiagnostic && row.status.runtime.diagnostic ? (
              <Callout
                tone={row.status.runtime.phase === "paused" ? "warning" : "danger"}
                message={formatDiagnostic(row.status.runtime.diagnostic, translate)}
                theme={theme}
              />
            ) : null}

            {inlineConfirm ? (
              <View
                style={{
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.statusWarning,
                  backgroundColor: theme.colors.surface2,
                  padding: 12,
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.foreground,
                    fontSize: 13,
                    fontWeight: "600",
                    lineHeight: 18,
                  }}
                >
                  {t("confirm.title")}
                </Text>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
                  {inlineConfirm.evaluation.reason === "unpreviewed"
                    ? t("confirm.unpreviewedSingle", { provider: providerName })
                    : [
                        inlineConfirm.evaluation.removed > 0
                          ? t("confirm.destructiveBody", { removed: inlineConfirm.evaluation.removed })
                          : null,
                        inlineConfirm.evaluation.clearsOverlay ? t("confirm.clearsOverlayNote") : null,
                        inlineConfirm.evaluation.emptiesCatalog ? t("confirm.emptiesCatalogNote") : null,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {inlineConfirm.evaluation.reason === "unpreviewed" ? (
                    <ActionButton
                      icon="eye"
                      label={t("confirm.previewFirst")}
                      variant="secondary"
                      compact
                      onPress={onPreviewBeforeConfirm}
                      theme={theme}
                    />
                  ) : null}
                  <ActionButton
                    icon="check"
                    label={t("confirm.confirmApply")}
                    variant="primary"
                    compact
                    onPress={onConfirmSync}
                    theme={theme}
                  />
                  <ActionButton
                    label={t("confirm.cancel")}
                    variant="ghost"
                    compact
                    onPress={onCancelConfirm}
                    theme={theme}
                  />
                </View>
              </View>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  padding: 3,
                  gap: 2,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <SubTab
                  label={
                    catalogLoading
                      ? t("catalog.tabCurrent")
                      : `${t("catalog.tabCurrent")} (${row.catalog?.effectiveModels.length ?? 0})`
                  }
                  active={activeTab === "current"}
                  onPress={() => onSelectTab("current")}
                  theme={theme}
                />
                <SubTab
                  label={diffTabLabel}
                  active={activeTab === "diff"}
                  badgeTone={row.operation ? describeProviderOutcome(row.operation).tone : undefined}
                  onPress={() => onSelectTab("diff")}
                  theme={theme}
                />
              </View>

              {isFileSync && row.status.syncable && !row.status.disabledInPaseo ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <ActionButton
                    icon="eye"
                    label={previewPending ? t("overview.previewing") : t("detail.preview")}
                    variant="secondary"
                    compact
                    disabled={!row.effectiveEnabled || operationBusy || settingsBusy}
                    busy={previewPending}
                    accessibilityLabel={t("a11y.providerAction", {
                      action: t("detail.preview"),
                      provider: providerName,
                    })}
                    onPress={onPreview}
                    theme={theme}
                  />
                  <ActionButton
                    icon="refresh-cw"
                    label={syncPending ? t("overview.syncing") : t("detail.sync")}
                    variant="primary"
                    compact
                    disabled={!row.effectiveEnabled || operationBusy || settingsBusy}
                    busy={syncPending}
                    accessibilityLabel={t("a11y.providerAction", {
                      action: t("detail.sync"),
                      provider: providerName,
                    })}
                    onPress={() => onSync()}
                    theme={theme}
                  />
                </View>
              ) : canManualRefresh ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <ActionButton
                    icon="refresh-cw"
                    label={refreshPending ? t("detail.refreshingNow") : t("detail.refreshNow")}
                    variant="primary"
                    compact
                    disabled={operationBusy || settingsBusy}
                    busy={refreshPending}
                    accessibilityLabel={t("a11y.providerAction", {
                      action: t("detail.refreshNow"),
                      provider: providerName,
                    })}
                    onPress={onRefresh}
                    theme={theme}
                  />
                </View>
              ) : null}
            </View>

            {activeTab === "current" && row.catalog ? (
              <CurrentCatalogView
                key={`current-${row.provider}`}
                catalog={row.catalog}
                baseProvider={row.status.baseProvider}
                strategy={row.effectiveStrategy}
                autoSyncMode={autoSyncMode}
                disabledInPaseo={row.status.disabledInPaseo}
                modelSortMode={row.effectiveModelSortMode}
                modelOrder={row.effectiveModelOrder}
                modelThinkingDefaults={row.effectiveModelThinkingDefaults}
                customModels={row.effectiveCustomModels}
                excludedModels={row.effectiveExcludedModels}
                manualCatalogDrift={row.manualCatalogDrift}
                applyingManualEdits={applyingManualEdits}
                savingPreferences={savingThisProvider || settingsBusy}
                operationBusy={operationBusy}
                syncPending={syncPending}
                loading={catalogLoading}
                error={catalogError}
                locale={locale}
                onRetry={onRetryCatalog}
                canPreview={
                  isFileSync &&
                  row.status.syncable &&
                  row.effectiveEnabled &&
                  !operationBusy &&
                  !settingsBusy &&
                  !row.status.disabledInPaseo
                }
                canSync={
                  isFileSync &&
                  row.status.syncable &&
                  row.effectiveEnabled &&
                  !row.status.disabledInPaseo
                }
                previewPending={previewPending}
                onPreview={onPreview}
                onSync={() => onSync()}
                canRefresh={
                  canManualRefresh &&
                  !operationBusy &&
                  !settingsBusy
                }
                refreshPending={refreshPending}
                onRefresh={onRefresh}
                onSavePreferences={onSaveSource}
                onSaveAndSync={onSaveAndSync}
                onSaveCustomModel={onSaveCustomModel}
                onDeleteOrHideModel={onDeleteOrHideModel}
                onRestoreHiddenModel={onRestoreHiddenModel}
                onRestoreAllHiddenModels={onRestoreAllHiddenModels}
                onReapplyManualEdits={onReapplyManualEdits}
                onSearchModelsDev={onSearchModelsDev}
                theme={theme}
              />
            ) : (
              <DiffResultView
                key={`diff-${row.provider}-${row.operation?.updatedAt ?? 0}`}
                entry={row.operation}
                strategy={row.effectiveStrategy}
                enabled={row.effectiveEnabled}
                canPreview={
                  isFileSync &&
                  row.status.syncable &&
                  row.effectiveEnabled &&
                  !operationBusy &&
                  !settingsBusy &&
                  !row.status.disabledInPaseo
                }
                canApply={
                  isFileSync &&
                  row.status.syncable &&
                  row.effectiveEnabled &&
                  !operationBusy &&
                  !settingsBusy &&
                  !row.status.disabledInPaseo
                }
                canRefresh={
                  canManualRefresh &&
                  !operationBusy &&
                  !settingsBusy
                }
                previewPending={previewPending}
                syncPending={syncPending}
                refreshPending={refreshPending}
                locale={locale}
                onPreview={onPreview}
                onApply={() => onSync()}
                onRefresh={onRefresh}
                onRequestClearOverride={
                  row.effectiveStaticOverrideMasking ? onRequestClearOverride : undefined
                }
                theme={theme}
              />
            )}
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}
