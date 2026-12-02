import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { SyncProviderStatus } from "../../shared/rpc";
import {
  type ModelSyncPreferences,
  providerPreferences,
  type SyncProvider,
} from "../../shared/settings";
import type { ProviderCatalogState } from "../catalog";
import {
  describeProviderOutcome,
  formatTimestamp,
  phaseTone,
  type ProviderOperationEntry,
  type StatusTone,
} from "../format";
import { messages } from "../messages";
import {
  sourceFormatForKind,
  validateSourcePathOverride,
} from "../provider";
import type { BatchOperationSummary, InspectorTab } from "../use-model-sync";
import { CurrentCatalogView, DiffResultView } from "./model-list";
import {
  ActionButton,
  AlertBox,
  EmptyPanel,
  MiniTag,
  SourcePathsDisclosure,
  StatusDot,
  toneColor,
} from "./ui";

export interface ProviderInspectorProps {
  values: ModelSyncPreferences;
  providers: readonly SyncProviderStatus[];
  selectedProvider?: SyncProvider;
  activeTab: InspectorTab;
  catalogs: Readonly<Record<SyncProvider, ProviderCatalogState>>;
  catalogLoading: boolean;
  catalogError?: string;
  resultsByProvider: Partial<Record<SyncProvider, ProviderOperationEntry>>;
  lastBatch: BatchOperationSummary | null;
  busy: boolean;
  actionsDisabled: boolean;
  isPendingOperation: (kind: "preview" | "sync", provider?: SyncProvider) => boolean;
  compact: boolean;
  locale: string;
  theme: PluginTheme;
  onSelectProvider: (provider: SyncProvider) => void;
  onSelectTab: (tab: InspectorTab) => void;
  onToggleProvider: (provider: SyncProvider, enabled: boolean) => void;
  onSaveSourcePath: (provider: SyncProvider, sourcePath: string) => void;
  onPreviewProvider: (provider: SyncProvider) => void;
  onSyncProvider: (provider: SyncProvider) => void;
  onRetryCatalog: () => void;
  onInspectBatchProvider: (provider: SyncProvider) => void;
  onDismissBatch: () => void;
}

function BatchSummaryBanner({
  batch,
  providers,
  resultsByProvider,
  onInspectProvider,
  onDismiss,
  theme,
}: {
  batch: BatchOperationSummary;
  providers: readonly SyncProviderStatus[];
  resultsByProvider: Partial<Record<SyncProvider, ProviderOperationEntry>>;
  onInspectProvider: (provider: SyncProvider) => void;
  onDismiss: () => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);
  const title =
    batch.kind === "preview" || batch.dryRun
      ? t("results.batchPreviewSummary")
      : t("results.batchSyncSummary");

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 13,
            fontWeight: "600",
            lineHeight: 18,
          }}
        >
          {title}
        </Text>
        <ActionButton
          variant="ghost"
          icon="x"
          label={t("results.dismiss")}
          onPress={onDismiss}
          theme={theme}
        />
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {batch.providers.map((provider) => {
          const entry = resultsByProvider[provider];
          if (!entry) return null;
          const providerStatus = providers.find((item) => item.provider === provider);
          const providerLabel =
            providerStatus?.label?.trim() ||
            (providerStatus ? t(`providers.${providerStatus.kind}`) : provider);
          const outcome = describeProviderOutcome(entry);
          const color = toneColor(theme, outcome.tone);
          return (
            <Pressable
              key={provider}
              accessibilityRole="button"
              onPress={() => onInspectProvider(provider)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: outcome.tone === "muted" ? theme.colors.border : color,
                backgroundColor: theme.colors.surface2,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <StatusDot tone={outcome.tone} size={6} theme={theme} />
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: 12,
                  fontWeight: "600",
                  lineHeight: 16,
                }}
              >
                {providerLabel}
              </Text>
              {providerLabel !== provider ? (
                <MiniTag label={provider} mono theme={theme} />
              ) : null}
              <Text
                style={{
                  color: outcome.tone === "muted" ? theme.colors.foregroundMuted : color,
                  fontSize: 12,
                  fontWeight: "500",
                  lineHeight: 16,
                }}
              >
                {t(`results.${outcome.key}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ProviderSwitcherBar({
  providers,
  selectedProvider,
  catalogs,
  catalogLoading,
  compact,
  onSelect,
  theme,
}: {
  providers: readonly SyncProviderStatus[];
  selectedProvider: SyncProvider;
  catalogs: Readonly<Record<SyncProvider, ProviderCatalogState>>;
  catalogLoading: boolean;
  compact: boolean;
  onSelect: (provider: SyncProvider) => void;
  theme: PluginTheme;
}) {
  const { t } = useTranslation(messages);

  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 4,
        padding: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {providers.map((providerStatus) => {
        const provider = providerStatus.provider;
        const providerLabel =
          providerStatus.label?.trim() || t(`providers.${providerStatus.kind}`);
        const active = provider === selectedProvider;
        const enabled = providerStatus.enabled;
        const runtime = providerStatus.runtime;
        const catalog = catalogs[provider];
        if (!catalog) return null;
        const phase = runtime?.phase ?? "idle";
        const dotTone: StatusTone =
          providerStatus.disabledInPaseo
            ? "muted"
            : catalog.sourceKind === "invalid"
              ? "danger"
              : phaseTone(phase, enabled);
        const count = catalog.primaryModels.length + catalog.additionalModels.length;
        const countLabel = catalogLoading
          ? "…"
          : catalog.sourceKind === "invalid"
            ? t("catalog.tabBadgeError")
            : String(count);

        return (
          <Pressable
            key={provider}
            accessibilityRole="tab"
            accessibilityLabel={t("a11y.selectProvider", {
              provider: providerLabel,
            })}
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(provider)}
            style={({ pressed }) => ({
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: compact ? "100%" : 132,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-start",
              gap: compact ? 5 : 7,
              minHeight: 36,
              paddingHorizontal: compact ? 6 : 10,
              paddingVertical: 6,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: active ? theme.colors.border : "transparent",
              backgroundColor: active ? theme.colors.surface1 : "transparent",
              opacity: pressed ? 0.78 : 1,
            })}
          >
            <StatusDot tone={dotTone} size={7} theme={theme} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: active
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted,
                  fontSize: compact ? 12 : 13,
                  fontWeight: active ? "600" : "500",
                  lineHeight: 17,
                  opacity: enabled || active ? 1 : 0.72,
                }}
              >
                {providerLabel}
              </Text>
              <Text
                numberOfLines={1}
                ellipsizeMode="middle"
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 10,
                  lineHeight: 13,
                  opacity: providerStatus.disabledInPaseo ? 0.5 : 0.8,
                }}
              >
                {provider}
                {providerStatus.disabledInPaseo
                  ? ` · ${t("providersSection.paseoDisabledTag")}`
                  : ""}
              </Text>
            </View>
            <View
              style={{
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                borderWidth: 1,
                borderColor:
                  catalog.sourceKind === "invalid"
                    ? theme.colors.statusDanger
                    : theme.colors.border,
              }}
            >
              <Text
                style={{
                  color:
                    catalog.sourceKind === "invalid"
                      ? theme.colors.statusDanger
                      : theme.colors.foregroundMuted,
                  fontSize: 11,
                  fontWeight: "600",
                  lineHeight: 14,
                }}
              >
                {countLabel}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function SubTabButton({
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

function SourcePathEditor({
  providerStatus,
  currentSourcePath,
  busy,
  disabled,
  onSave,
}: {
  providerStatus: SyncProviderStatus;
  currentSourcePath?: string;
  busy: boolean;
  disabled: boolean;
  onSave: (sourcePath: string) => void;
}) {
  const { t } = useTranslation(messages);
  const [draft, setDraft] = useState(currentSourcePath ?? "");
  const validation = validateSourcePathOverride(draft, providerStatus.kind);
  const format = t(`sourceFormats.${sourceFormatForKind(providerStatus.kind)}`);
  const validationError =
    validation.issue === "absolute"
      ? t("providersSection.sourcePathAbsoluteError")
      : validation.issue === "format"
        ? t("providersSection.sourcePathFormatError", { format })
        : undefined;
  const normalizedCurrent = currentSourcePath?.trim() || "";
  const unchanged = (validation.sourcePath ?? "") === normalizedCurrent;

  return (
    <>
      <SettingsInput
        label={t("providersSection.sourcePathLabel")}
        hint={t("providersSection.sourcePathHint", { format })}
        initialValue={currentSourcePath ?? ""}
        placeholder={t("providersSection.sourcePathPlaceholder")}
        error={validationError}
        disabled={busy || disabled}
        onChangeText={setDraft}
      />
      <SettingsAction
        label={t("providersSection.sourcePathSaveLabel")}
        hint={t("providersSection.sourcePathSaveHint")}
        actionLabel={
          busy
            ? t("providersSection.sourcePathSaving")
            : t("providersSection.sourcePathSave")
        }
        disabled={busy || disabled || Boolean(validation.issue) || unchanged}
        onPress={() => onSave(validation.sourcePath ?? "")}
      />
    </>
  );
}

export function ProviderInspector({
  values,
  providers,
  selectedProvider,
  activeTab,
  catalogs,
  catalogLoading,
  catalogError,
  resultsByProvider,
  lastBatch,
  busy,
  actionsDisabled,
  isPendingOperation,
  compact,
  locale,
  theme,
  onSelectProvider,
  onSelectTab,
  onToggleProvider,
  onSaveSourcePath,
  onPreviewProvider,
  onSyncProvider,
  onRetryCatalog,
  onInspectBatchProvider,
  onDismissBatch,
}: ProviderInspectorProps) {
  const { t } = useTranslation(messages);

  if (providers.length === 0) {
    return (
      <EmptyPanel
        icon="server"
        title={t("providersSection.noProvidersTitle")}
        hint={t("providersSection.noProvidersHint")}
        action={{
          label: t("overview.refresh"),
          icon: "refresh-cw",
          onPress: onRetryCatalog,
        }}
        theme={theme}
      />
    );
  }

  const selectedStatus =
    providers.find((provider) => provider.provider === selectedProvider) ?? providers[0]!;
  const selectedId = selectedStatus.provider;
  const providerName =
    selectedStatus.label?.trim() || t(`providers.${selectedStatus.kind}`);
  const enabled = selectedStatus.enabled;
  const disabledInPaseo = selectedStatus.disabledInPaseo;
  const runtime = selectedStatus.runtime;
  const catalog = catalogs[selectedId];
  const resultEntry = resultsByProvider[selectedId];
  const currentSourcePath = providerPreferences(values, selectedId)?.sourcePath;
  if (!catalog) {
    return (
      <EmptyPanel
        icon="server"
        title={t("providersSection.noProvidersTitle")}
        hint={t("providersSection.noProvidersHint")}
        action={{
          label: t("overview.refresh"),
          icon: "refresh-cw",
          onPress: onRetryCatalog,
        }}
        theme={theme}
      />
    );
  }

  const phase = runtime?.phase ?? "idle";
  const checkedText = formatTimestamp(runtime?.lastCheckedAt, locale) ?? t("time.never");
  const syncedText = formatTimestamp(runtime?.lastSyncedAt, locale) ?? t("time.never");
  const statusHint = disabledInPaseo
    ? t("providersSection.paseoDisabledHint")
    : enabled
      ? `${t(`phases.${phase}`)} · ${t("providersSection.timestamps", {
          checked: checkedText,
          synced: syncedText,
        })}`
      : t("providersSection.disabledHint");

  const previewPending = isPendingOperation("preview", selectedId);
  const syncPending = isPendingOperation("sync", selectedId);
  const cardActionsDisabled = actionsDisabled || !enabled || disabledInPaseo;

  const previewLabel = previewPending ? t("overview.previewing") : t("providersSection.preview");
  const syncLabel = syncPending ? t("overview.syncing") : t("providersSection.sync");

  const totalModels = catalog.primaryModels.length + catalog.additionalModels.length;
  const currentTabLabel = catalogLoading
    ? t("catalog.tabCurrent")
    : `${t("catalog.tabCurrent")} (${totalModels})`;

  const diffOutcome = resultEntry ? describeProviderOutcome(resultEntry) : undefined;
  const diffTabLabel =
    resultEntry && !diffOutcome?.isPreview ? t("catalog.tabLastSync") : t("catalog.tabDiff");

  return (
    <View style={{ gap: 12 }}>
      {lastBatch ? (
        <BatchSummaryBanner
          batch={lastBatch}
          providers={providers}
          resultsByProvider={resultsByProvider}
          onInspectProvider={onInspectBatchProvider}
          onDismiss={onDismissBatch}
          theme={theme}
        />
      ) : null}

      <ProviderSwitcherBar
        providers={providers}
        selectedProvider={selectedId}
        catalogs={catalogs}
        catalogLoading={catalogLoading}
        compact={compact}
        onSelect={onSelectProvider}
        theme={theme}
      />

      <SettingsCard>
        <SettingsSwitch
          label={providerName}
          hint={statusHint}
          value={enabled}
          disabled={busy || disabledInPaseo}
          onValueChange={(nextEnabled) => onToggleProvider(selectedId, nextEnabled)}
        />

        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              selectable
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: 12,
                lineHeight: 16,
              }}
            >
              {t("providersSection.providerIdLabel")}
            </Text>
            <MiniTag label={selectedId} mono theme={theme} />
            {disabledInPaseo ? (
              <MiniTag
                label={t("providersSection.paseoDisabledTag")}
                tone="warning"
                theme={theme}
              />
            ) : null}
          </View>

          {disabledInPaseo ? (
            <AlertBox
              tone="warning"
              message={t("providersSection.paseoDisabledNotice")}
              theme={theme}
            />
          ) : null}

          {enabled && !disabledInPaseo && runtime?.error ? (
            <AlertBox
              tone={phase === "paused" ? "warning" : "danger"}
              message={runtime.error}
              theme={theme}
            />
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
              <SubTabButton
                label={currentTabLabel}
                active={activeTab === "current"}
                onPress={() => onSelectTab("current")}
                theme={theme}
              />
              <SubTabButton
                label={diffTabLabel}
                active={activeTab === "diff"}
                badgeTone={diffOutcome?.tone}
                onPress={() => onSelectTab("diff")}
                theme={theme}
              />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
                onPress={() => onPreviewProvider(selectedId)}
                theme={theme}
              />
              <ActionButton
                icon="refresh-cw"
                label={syncLabel}
                variant={values.dryRun ? "secondary" : "primary"}
                compact={compact}
                disabled={cardActionsDisabled || values.dryRun}
                busy={syncPending}
                accessibilityLabel={t("a11y.providerAction", {
                  action: syncLabel,
                  provider: providerName,
                })}
                onPress={() => onSyncProvider(selectedId)}
                theme={theme}
              />
            </View>
          </View>

          {activeTab === "current" ? (
            <CurrentCatalogView
              key={selectedId}
              catalog={catalog}
              providerName={providerName}
              loading={catalogLoading}
              error={catalogError}
              onRetry={onRetryCatalog}
              canPreview={!cardActionsDisabled}
              previewPending={previewPending}
              onPreview={() => onPreviewProvider(selectedId)}
              theme={theme}
            />
          ) : (
            <DiffResultView
              key={`${selectedId}-${resultEntry?.updatedAt ?? 0}`}
              entry={resultEntry}
              enabled={enabled}
              canPreview={!cardActionsDisabled}
              previewPending={previewPending}
              locale={locale}
              onPreview={() => onPreviewProvider(selectedId)}
              theme={theme}
            />
          )}

          <SourcePathEditor
            key={`${selectedId}-${currentSourcePath ?? ""}`}
            providerStatus={selectedStatus}
            currentSourcePath={currentSourcePath}
            busy={busy}
            disabled={disabledInPaseo}
            onSave={(sourcePath) => onSaveSourcePath(selectedId, sourcePath)}
          />

          <SourcePathsDisclosure
            key={`sources-${selectedId}`}
            label={t("providersSection.sourcesLabel")}
            paths={runtime?.sources ?? []}
            emptyLabel={t("providersSection.noSources")}
            accessibilityLabel={t("a11y.toggleSources")}
            originLabel={t(`sourceOrigins.${selectedStatus.sourceOrigin}`)}
            sourceError={selectedStatus.sourceError}
            theme={theme}
          />
        </View>
      </SettingsCard>
    </View>
  );
}
