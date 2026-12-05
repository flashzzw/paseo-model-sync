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
import type { HostPlatform, SourceFormatDescriptor } from "../../shared/rpc";
import type { SourceFormatId } from "../../shared/settings";
import { formatDiagnostic, formatSourceFormatLabel, type TranslateFn } from "../diagnostics";
import { describeProviderOutcome, formatTimestamp, type StatusTone } from "../format";
import { messages } from "../messages";
import type { InspectorTab, PendingSyncConfirmation, ProviderSourcePatch } from "../use-model-sync";
import {
  resolveProviderLabel,
  shouldAutoExpandSourcePanel,
  validateOverridePathHint,
  type ProviderRowViewModel,
} from "../workspace-state";
import { CurrentCatalogView, DiffResultView } from "./model-list";
import { ActionButton, Badge, Callout, MONOSPACE_FONT, StatusDot } from "./ui";

const AUTO_FORMAT_VALUE = "__auto__";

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

function SourceStatusBar({
  row,
  formats,
  platform,
  saving,
  disabled,
  onSaveSource,
  onResetSource,
  theme,
}: {
  row: ProviderRowViewModel;
  formats: readonly SourceFormatDescriptor[];
  platform: HostPlatform;
  saving: boolean;
  disabled: boolean;
  onSaveSource: (patch: ProviderSourcePatch) => Promise<boolean>;
  onResetSource: () => Promise<boolean>;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;

  const autoOpen = shouldAutoExpandSourcePanel(row.status);
  const [expanded, setExpanded] = useState(autoOpen);
  const [draftFormat, setDraftFormat] = useState<string>(
    row.status.sourceFormatOrigin === "override" && row.effectiveSourceFormat
      ? row.effectiveSourceFormat
      : AUTO_FORMAT_VALUE,
  );
  const [draftPath, setDraftPath] = useState(row.effectiveSourcePath ?? "");
  const [inputResetCount, setInputResetCount] = useState(0);

  // Sync draft state when opening a different provider or after reset.
  useEffect(() => {
    setExpanded(shouldAutoExpandSourcePanel(row.status));
    setDraftFormat(
      row.status.sourceFormatOrigin === "override" && row.effectiveSourceFormat
        ? row.effectiveSourceFormat
        : AUTO_FORMAT_VALUE,
    );
    setDraftPath(row.effectiveSourcePath ?? "");
    setInputResetCount((count) => count + 1);
  }, [
    row.provider,
    row.status.sourceFormatOrigin,
    row.effectiveSourceFormat,
    row.effectiveSourcePath,
  ]);

  const autoFormatId: SourceFormatId | undefined =
    row.status.sourceFormatOrigin === "auto" ? row.status.sourceFormat : undefined;
  const effectiveFormatId: SourceFormatId | undefined =
    draftFormat === AUTO_FORMAT_VALUE ? autoFormatId : draftFormat;
  const activeDescriptor = formats.find((item) => item.id === effectiveFormatId);
  const pathValidation = validateOverridePathHint(draftPath, activeDescriptor, platform);

  const extensionsText = activeDescriptor?.extensions.join(" / ") ?? ".json";
  const pathPlaceholder =
    platform === "win32"
      ? activeDescriptor?.placeholderWin32 ?? "C:\\path\\to\\models.json"
      : activeDescriptor?.placeholderPosix ?? "/path/to/models.json";

  const pathError =
    pathValidation.issue === "required"
      ? t("detail.sourcePathRequiredError", { extensions: extensionsText })
      : pathValidation.issue === "absolute"
        ? t("detail.sourcePathAbsoluteError")
        : pathValidation.issue === "format"
          ? t("detail.sourcePathFormatError", { extensions: extensionsText })
          : undefined;

  const currentFormatValue =
    row.status.sourceFormatOrigin === "override" && row.effectiveSourceFormat
      ? row.effectiveSourceFormat
      : AUTO_FORMAT_VALUE;
  const currentPathValue = row.effectiveSourcePath?.trim() ?? "";
  const effectiveDraftPath = effectiveFormatId ? draftPath.trim() : "";
  const draftChanged =
    draftFormat !== currentFormatValue || effectiveDraftPath !== currentPathValue;
  const hasOverride =
    row.status.sourceFormatOrigin === "override" || Boolean(row.effectiveSourcePath);

  const displayFormatLabel = row.effectiveSourceFormat
    ? formatSourceFormatLabel(row.effectiveSourceFormat, translate)
    : t("roster.catalogOnlyTag");
  const originLabel = t(`sourceOrigins.${row.status.sourceOrigin}`);
  const watchPaths = row.status.runtime.sources;

  const formatOptions = [
    { label: t("formats.auto"), value: AUTO_FORMAT_VALUE },
    ...formats.map((desc) => ({
      label: formatSourceFormatLabel(desc.id, translate),
      value: desc.id,
    })),
  ];

  function handleFormatChange(nextFormat: string) {
    setDraftFormat(nextFormat);
    const nextEffectiveFormatId =
      nextFormat === AUTO_FORMAT_VALUE ? autoFormatId : nextFormat;
    if (!nextEffectiveFormatId) {
      setDraftPath("");
      setInputResetCount((count) => count + 1);
    }
  }

  async function handleSave() {
    const patch: ProviderSourcePatch = {
      sourceFormat: draftFormat === AUTO_FORMAT_VALUE ? null : draftFormat,
      sourcePath: effectiveFormatId ? (draftPath.trim() || null) : null,
    };
    await onSaveSource(patch);
  }

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor:
          row.status.sourceOrigin === "unresolved"
            ? theme.colors.statusWarning
            : theme.colors.border,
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
          <Icon name="file-text" size={14} color={theme.colors.foregroundMuted} />
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: 12,
              fontWeight: "600",
              lineHeight: 16,
            }}
          >
            {t("detail.sourceSummaryFormat", { format: displayFormatLabel })}
          </Text>
          <Badge
            label={originLabel}
            tone={row.status.sourceOrigin === "unresolved" ? "warning" : "muted"}
            theme={theme}
          />
          {watchPaths.length > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              · {t("detail.sourceSummaryFiles", { count: watchPaths.length })}
            </Text>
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

      {row.status.sourceDiagnostic ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: expanded ? 6 : 10 }}>
          <Callout
            tone="warning"
            message={formatDiagnostic(row.status.sourceDiagnostic, translate)}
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
              label={t("detail.sourceFormatLabel")}
              hint={t("detail.sourceFormatHint")}
              value={draftFormat}
              options={formatOptions}
              disabled={saving || disabled}
              onValueChange={handleFormatChange}
            />
            {effectiveFormatId ? (
              <SettingsInput
                key={`${row.provider}-${currentPathValue}-${inputResetCount}`}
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
          </SettingsCard>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ActionButton
              icon="check"
              label={saving ? t("detail.savingSource") : t("detail.saveSource")}
              variant="primary"
              compact
              disabled={
                saving ||
                disabled ||
                !draftChanged ||
                pathValidation.issue !== undefined
              }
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

          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {t("detail.sourceFilesTitle")}
            </Text>
            {watchPaths.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {t("detail.noSourceFiles")}
              </Text>
            ) : (
              watchPaths.map((path) => (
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
        </View>
      ) : null}
    </View>
  );
}

export function ProviderDetailModal({
  row,
  formats,
  platform,
  activeTab,
  catalogLoading,
  catalogError,
  savingThisProvider,
  settingsBusy,
  operationBusy,
  previewPending,
  syncPending,
  inlineConfirm,
  locale,
  theme,
  onClose,
  onSelectTab,
  onToggleEnabled,
  onSaveSource,
  onResetSource,
  onPreview,
  onSync,
  onConfirmSync,
  onPreviewBeforeConfirm,
  onCancelConfirm,
  onRetryCatalog,
}: {
  row: ProviderRowViewModel | undefined;
  formats: readonly SourceFormatDescriptor[];
  platform: HostPlatform;
  activeTab: InspectorTab;
  catalogLoading: boolean;
  catalogError?: string;
  savingThisProvider: boolean;
  settingsBusy: boolean;
  operationBusy: boolean;
  previewPending: boolean;
  syncPending: boolean;
  inlineConfirm: PendingSyncConfirmation | null;
  locale: string;
  theme: PluginTheme;
  onClose: () => void;
  onSelectTab: (tab: InspectorTab) => void;
  onToggleEnabled: (enabled: boolean) => void;
  onSaveSource: (patch: ProviderSourcePatch) => Promise<boolean>;
  onResetSource: () => Promise<boolean>;
  onPreview: () => void;
  onSync: (options?: { skipConfirm?: boolean }) => void;
  onConfirmSync: () => void;
  onPreviewBeforeConfirm: () => void;
  onCancelConfirm: () => void;
  onRetryCatalog: () => void;
}) {
  const { t } = useTranslation(messages);
  const translate = t as TranslateFn;

  const providerName = row ? resolveProviderLabel(row.status, translate) : "";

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
              {row.status.disabledInPaseo ? (
                <Badge label={t("roster.disabledInPaseoTag")} tone="warning" theme={theme} />
              ) : null}
              {!row.status.availableInPaseo && !row.status.disabledInPaseo ? (
                <Badge label={t("roster.unavailableTag")} theme={theme} />
              ) : null}
              {row.status.syncable && !row.status.disabledInPaseo ? (
                <Badge label={t(`phases.${row.status.runtime.phase}`)} tone={row.dotTone} theme={theme} />
              ) : null}
            </View>

            {row.status.disabledInPaseo ? (
              <Callout tone="warning" message={t("detail.disabledInPaseoNotice")} theme={theme} />
            ) : !row.status.availableInPaseo ? (
              <Callout message={t("detail.unavailableNotice")} theme={theme} />
            ) : null}

            {row.status.syncable && !row.status.disabledInPaseo ? (
              <SettingsCard>
                <SettingsSwitch
                  label={t("detail.enableSync")}
                  hint={`${t("detail.enableSyncHint")} · ${t("detail.timestamps", {
                    checked: formatTimestamp(row.status.runtime.lastCheckedAt, locale) ?? t("time.never"),
                    synced: formatTimestamp(row.status.runtime.lastSyncedAt, locale) ?? t("time.never"),
                  })}`}
                  value={row.effectiveEnabled}
                  disabled={settingsBusy || savingThisProvider}
                  onValueChange={onToggleEnabled}
                />
              </SettingsCard>
            ) : null}

            <SourceStatusBar
              row={row}
              formats={formats}
              platform={platform}
              saving={savingThisProvider}
              disabled={row.status.disabledInPaseo}
              onSaveSource={onSaveSource}
              onResetSource={onResetSource}
              theme={theme}
            />

            {!row.status.syncable && !row.status.disabledInPaseo ? (
              <Callout message={t("detail.catalogOnlyBanner")} theme={theme} />
            ) : null}

            {row.effectiveEnabled && !row.status.disabledInPaseo && row.status.runtime.diagnostic ? (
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
                  label={
                    row.operation && !describeProviderOutcome(row.operation).isPreview
                      ? t("catalog.tabLastSync")
                      : t("catalog.tabDiff")
                  }
                  active={activeTab === "diff"}
                  badgeTone={row.operation ? describeProviderOutcome(row.operation).tone : undefined}
                  onPress={() => onSelectTab("diff")}
                  theme={theme}
                />
              </View>

              {row.status.syncable && !row.status.disabledInPaseo ? (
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
              ) : null}
            </View>

            {activeTab === "current" && row.catalog ? (
              <CurrentCatalogView
                key={`current-${row.provider}`}
                catalog={row.catalog}
                syncable={row.status.syncable}
                loading={catalogLoading}
                error={catalogError}
                onRetry={onRetryCatalog}
                canPreview={row.effectiveEnabled && !operationBusy && !settingsBusy && !row.status.disabledInPaseo}
                previewPending={previewPending}
                onPreview={onPreview}
                theme={theme}
              />
            ) : (
              <DiffResultView
                key={`diff-${row.provider}-${row.operation?.updatedAt ?? 0}`}
                entry={row.operation}
                syncable={row.status.syncable}
                enabled={row.effectiveEnabled}
                canPreview={row.effectiveEnabled && !operationBusy && !settingsBusy && !row.status.disabledInPaseo}
                canApply={row.effectiveEnabled && !operationBusy && !settingsBusy && !row.status.disabledInPaseo}
                previewPending={previewPending}
                syncPending={syncPending}
                locale={locale}
                onPreview={onPreview}
                onApply={() => onSync()}
                theme={theme}
              />
            )}
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}
