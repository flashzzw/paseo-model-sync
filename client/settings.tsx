import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { summarizeCatalogCounts } from "./catalog";
import { ProviderInspector } from "./components/provider-inspector";
import { ActionButton, AlertBox, StatusBadge } from "./components/ui";
import { errorMessage, type StatusTone } from "./format";
import { useModelSyncController } from "./use-model-sync";

export function ModelSyncSettings(props: PluginSurfaceProps) {
  return <SettingsContent key={props.host.id} {...props} />;
}

function SettingsContent({ theme, layout, host }: PluginSurfaceProps) {
  const controller = useModelSyncController(host.id);
  const {
    t,
    locale,
    settings,
    status,
    currentConfig,
    catalogs,
    operation,
    values,
    providers,
    selected,
    selectedProvider,
    setSelectedProvider,
    activeTab,
    setActiveTab,
    resultsByProvider,
    lastBatch,
    dismissBatch,
    inspectProviderDiff,
    busy,
    isRefreshing,
    settingsAction,
    saveError,
    actionsDisabled,
    save,
    saveProvider,
    reloadSettings,
    resetSettings,
    refreshAll,
    run,
    isPendingOperation,
  } = controller;

  const mutedTextStyle = {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    lineHeight: 19,
  };

  const overviewState: { label: string; hint: string; tone: StatusTone } = !values
    ? {
        label: t("overview.statusLoading"),
        hint: t("overview.hintNoProviders"),
        tone: "muted",
      }
    : selected.length === 0
      ? {
          label: t("overview.statusNoProviders"),
          hint: t("overview.hintNoProviders"),
          tone: "warning",
        }
      : values.autoSync
        ? values.dryRun
          ? {
              label: t("overview.statusAutoPreview"),
              hint: t("overview.hintAutoPreview"),
              tone: "accent",
            }
          : {
              label: t("overview.statusAutoApply"),
              hint: t("overview.hintAutoApply"),
              tone: "success",
            }
        : values.dryRun
          ? {
              label: t("overview.statusManualPreview"),
              hint: t("overview.hintManualPreview"),
              tone: "muted",
            }
          : {
              label: t("overview.statusManualApply"),
              hint: t("overview.hintManualApply"),
              tone: "accent",
            };

  const catalogCounts = summarizeCatalogCounts(catalogs);
  const statusSummaryHint =
    !currentConfig.isPending && !currentConfig.isError && values
      ? `${overviewState.hint} · ${t("overview.summaryMeta", {
          enabled: selected.length,
          total: providers.length,
          models: catalogCounts.effectiveCount,
        })}`
      : overviewState.hint;

  const previewAllPending = isPendingOperation("preview");
  const syncAllPending = isPendingOperation("sync");
  const previewAllLabel = previewAllPending ? t("overview.previewing") : t("overview.previewAll");
  const syncAllLabel = syncAllPending ? t("overview.syncing") : t("overview.syncAll");

  return (
    <View style={{ gap: layout.compact ? 20 : 24, backgroundColor: theme.colors.surface0 }}>
      {settings.status !== "ready" ? (
        <SettingsSection title={t("screen.title")}>
          <SettingsCard>
            {settings.status === "loading" ? (
              <SettingsRow label={t("settingsState.loading")} />
            ) : (
              <>
                <SettingsAction
                  label={
                    settings.status === "invalid"
                      ? t("settingsState.invalidTitle")
                      : t("settingsState.loadErrorTitle")
                  }
                  error={settings.error}
                  hint={t("settingsState.loadErrorHint")}
                  actionLabel={
                    settingsAction === "reload"
                      ? t("settingsState.reloading")
                      : t("settingsState.reload")
                  }
                  disabled={busy}
                  onPress={() => void reloadSettings()}
                />
                {settings.status === "invalid" ? (
                  <SettingsAction
                    label={t("settingsState.reset")}
                    actionLabel={
                      settingsAction === "reset"
                        ? t("settingsState.resetting")
                        : t("settingsState.reset")
                    }
                    disabled={busy}
                    onPress={() => void resetSettings()}
                  />
                ) : null}
              </>
            )}
          </SettingsCard>
        </SettingsSection>
      ) : (
        <>
          {saveError ? (
            <SettingsCard>
              <SettingsAction
                label={t("settingsState.saveFailedTitle")}
                error={saveError}
                hint={t("settingsState.saveFailedHint")}
                actionLabel={
                  settingsAction === "reload"
                    ? t("settingsState.reloading")
                    : t("settingsState.reload")
                }
                disabled={busy}
                onPress={() => void reloadSettings()}
              />
            </SettingsCard>
          ) : null}

          {status.data?.settingsError ? (
            <SettingsCard>
              <SettingsAction
                label={t("overview.settingsErrorTitle")}
                error={status.data.settingsError}
                hint={t("overview.settingsErrorHint")}
                actionLabel={
                  settingsAction === "reload"
                    ? t("settingsState.reloading")
                    : t("settingsState.reload")
                }
                disabled={busy}
                onPress={() => void reloadSettings()}
              />
              <SettingsAction
                label={t("settingsState.reset")}
                actionLabel={
                  settingsAction === "reset"
                    ? t("settingsState.resetting")
                    : t("settingsState.reset")
                }
                disabled={busy}
                onPress={() => void resetSettings()}
              />
            </SettingsCard>
          ) : null}

          <SettingsSection
            title={t("overview.title")}
            trailing={
              <ActionButton
                variant="ghost"
                icon="refresh-cw"
                label={
                  isRefreshing
                    ? t("overview.refreshing")
                    : status.isError || currentConfig.isError
                      ? t("overview.retry")
                      : t("overview.refresh")
                }
                disabled={isRefreshing}
                busy={isRefreshing}
                onPress={refreshAll}
                theme={theme}
              />
            }
          >
            <SettingsCard>
              <SettingsRow label={t("overview.stateRowLabel")} hint={statusSummaryHint}>
                <StatusBadge
                  dot
                  label={status.isPending ? t("overview.statusLoading") : overviewState.label}
                  tone={status.isPending ? "muted" : overviewState.tone}
                  theme={theme}
                />
              </SettingsRow>

              {status.isError ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 6 }}>
                  <AlertBox
                    tone="danger"
                    message={t("overview.statusErrorMessage", {
                      error: errorMessage(status.error),
                    })}
                    theme={theme}
                  />
                  {status.data ? (
                    <Text style={mutedTextStyle}>{t("overview.statusStaleHint")}</Text>
                  ) : null}
                </View>
              ) : null}

              <SettingsSelect<"preview" | "apply">
                label={t("overview.modeLabel")}
                hint={
                  settings.values.dryRun ? t("overview.modeHintPreview") : t("overview.modeHintApply")
                }
                value={settings.values.dryRun ? "preview" : "apply"}
                options={[
                  { label: t("overview.modePreviewOption"), value: "preview" },
                  { label: t("overview.modeApplyOption"), value: "apply" },
                ]}
                disabled={busy}
                onValueChange={(mode) => void save({ dryRun: mode === "preview" })}
              />

              <SettingsSwitch
                label={t("overview.autoSyncLabel")}
                hint={
                  settings.values.dryRun
                    ? t("overview.autoSyncHintPreview")
                    : t("overview.autoSyncHintApply")
                }
                value={settings.values.autoSync}
                disabled={busy}
                onValueChange={(autoSync) => void save({ autoSync })}
              />

              <SettingsRow
                label={t("overview.quickActionsLabel")}
                hint={settings.values.dryRun ? t("providersSection.previewOnlySyncHint") : undefined}
              >
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <ActionButton
                    icon="eye"
                    label={previewAllLabel}
                    variant={settings.values.dryRun ? "primary" : "secondary"}
                    compact={layout.compact}
                    disabled={actionsDisabled}
                    busy={previewAllPending}
                    onPress={() => run("preview")}
                    theme={theme}
                  />
                  <ActionButton
                    icon="refresh-cw"
                    label={syncAllLabel}
                    variant={settings.values.dryRun ? "secondary" : "primary"}
                    compact={layout.compact}
                    disabled={actionsDisabled || settings.values.dryRun}
                    busy={syncAllPending}
                    onPress={() => run("sync")}
                    theme={theme}
                  />
                </View>
              </SettingsRow>

              {operation.isError ? (
                <SettingsRow
                  label={t("results.operationErrorTitle")}
                  error={errorMessage(operation.error)}
                  hint={t("results.operationErrorHint")}
                />
              ) : null}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection
            title={t("providersSection.title")}
            info={<Text style={mutedTextStyle}>{t("providersSection.info")}</Text>}
          >
            <ProviderInspector
              values={settings.values}
              providers={providers}
              selectedProvider={selectedProvider}
              activeTab={activeTab}
              catalogs={catalogs}
              catalogLoading={currentConfig.isPending}
              catalogError={currentConfig.isError ? errorMessage(currentConfig.error) : undefined}
              resultsByProvider={resultsByProvider}
              lastBatch={lastBatch}
              busy={busy}
              actionsDisabled={actionsDisabled}
              isPendingOperation={isPendingOperation}
              compact={layout.compact}
              locale={locale}
              theme={theme}
              onSelectProvider={setSelectedProvider}
              onSelectTab={setActiveTab}
              onToggleProvider={(provider, nextEnabled) =>
                void saveProvider(provider, { enabled: nextEnabled })
              }
              onSaveSourcePath={(provider, sourcePath) =>
                void saveProvider(provider, { sourcePath })
              }
              onPreviewProvider={(provider) => run("preview", provider)}
              onSyncProvider={(provider) => run("sync", provider)}
              onRetryCatalog={refreshAll}
              onInspectBatchProvider={inspectProviderDiff}
              onDismissBatch={dismissBatch}
            />
          </SettingsSection>
        </>
      )}
    </View>
  );
}
