import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import {
  DEFAULT_REFRESH_INTERVAL_SEC,
  type AutoSyncMode,
} from "../shared/settings";
import { ProviderDetailModal } from "./components/provider-detail-modal";
import { ProviderRoster } from "./components/provider-roster";
import { ActionButton, Callout } from "./components/ui";
import { formatDiagnostic, type TranslateFn } from "./diagnostics";
import { errorMessage, formatRefreshInterval } from "./format";
import { useModelSyncController } from "./use-model-sync";
import { resolveProviderLabel } from "./workspace-state";

const REFRESH_INTERVAL_PRESETS = [0, 60, 300, 900, 1800, 3600] as const;

export function ModelSyncSettings(props: PluginSurfaceProps) {
  return <SettingsContent key={props.host.id} {...props} />;
}

function SettingsContent({ theme, layout, host }: PluginSurfaceProps) {
  const ctrl = useModelSyncController(host.id);
  const { t, locale, settings, snapshot, statusQuery, currentConfig, roster, operation } = ctrl;
  const translate = t as TranslateFn;

  const mutedTextStyle = {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    lineHeight: 19,
  };

  const openRow = ctrl.openProviderId
    ? roster.all.find((item) => item.provider === ctrl.openProviderId)
    : undefined;

  const previewAllPending = ctrl.isPendingOperation("preview");
  const syncAllPending = ctrl.isPendingOperation("sync");
  const refreshAllPending = ctrl.isPendingOperation("refresh");

  const autoSyncMode: AutoSyncMode = ctrl.values?.autoSyncMode ?? "off";
  const autoRefreshEnabled = ctrl.values?.autoRefreshEnabled ?? false;
  const defaultRefreshIntervalSec =
    ctrl.values?.defaultRefreshIntervalSec ?? DEFAULT_REFRESH_INTERVAL_SEC;

  const autoSyncHintBase =
    autoSyncMode === "apply"
      ? t("overview.autoSyncHintApply")
      : autoSyncMode === "preview"
        ? t("overview.autoSyncHintPreview")
        : t("overview.autoSyncHintOff");

  const autoSyncHint =
    !currentConfig.isPending && !currentConfig.isError && ctrl.values
      ? `${autoSyncHintBase} · ${t("overview.summaryMeta", {
          fileEnabled: roster.activeFileSyncIds.length,
          fileTotal: roster.fileSync.length,
          discoveryEnabled: roster.activeDiscoveryRefreshIds.length,
          discoveryTotal: roster.discoveryRefresh.length,
          models: roster.totalEffectiveModels,
        })}`
      : autoSyncHintBase;

  const intervalValues = REFRESH_INTERVAL_PRESETS.includes(
    defaultRefreshIntervalSec as (typeof REFRESH_INTERVAL_PRESETS)[number],
  )
    ? [...REFRESH_INTERVAL_PRESETS]
    : [...REFRESH_INTERVAL_PRESETS, defaultRefreshIntervalSec].sort((a, b) => a - b);

  const intervalOptions = intervalValues.map((seconds) => ({
    label: formatRefreshInterval(seconds, translate),
    value: String(seconds),
  }));

  const batchConfirm =
    ctrl.pendingConfirmation?.scope === "batch" ? ctrl.pendingConfirmation : null;
  const singleConfirm =
    ctrl.pendingConfirmation?.scope === "single" &&
    ctrl.pendingConfirmation.provider === openRow?.provider
      ? ctrl.pendingConfirmation
      : null;

  const firstMasked = roster.maskedProviders[0];
  const maskedMessage =
    roster.maskedProviders.length === 1 && firstMasked
      ? t("overview.maskedBannerSingle", {
          provider: resolveProviderLabel(firstMasked.status, translate),
          count:
            firstMasked.catalog?.configured.state === "configured"
              ? firstMasked.catalog.configured.models.length
              : firstMasked.status.staticOverrideModelsCount,
        })
      : roster.maskedProviders.length > 1
        ? t("overview.maskedBannerMultiple", {
            providers: roster.maskedProviders
              .map((row) => resolveProviderLabel(row.status, translate))
              .join(", "),
          })
        : "";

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
                    ctrl.settingsAction === "reload"
                      ? t("settingsState.reloading")
                      : t("settingsState.reload")
                  }
                  disabled={ctrl.settingsBusy}
                  onPress={() => void ctrl.reloadSettings()}
                />
                {settings.status === "invalid" ? (
                  <SettingsAction
                    label={t("settingsState.reset")}
                    actionLabel={
                      ctrl.settingsAction === "reset"
                        ? t("settingsState.resetting")
                        : t("settingsState.reset")
                    }
                    disabled={ctrl.settingsBusy}
                    onPress={() => void ctrl.resetSettings()}
                  />
                ) : null}
              </>
            )}
          </SettingsCard>
        </SettingsSection>
      ) : (
        <>
          {ctrl.saveError || snapshot?.settingsError ? (
            <SettingsCard>
              <SettingsAction
                label={
                  ctrl.saveError
                    ? t("settingsState.saveFailedTitle")
                    : t("overview.settingsErrorTitle")
                }
                error={
                  ctrl.saveError ??
                  (snapshot?.settingsError
                    ? formatDiagnostic(snapshot.settingsError, translate)
                    : undefined)
                }
                hint={
                  ctrl.saveError ? t("settingsState.saveFailedHint") : t("overview.settingsErrorHint")
                }
                actionLabel={
                  ctrl.settingsAction === "reload"
                    ? t("settingsState.reloading")
                    : t("settingsState.reload")
                }
                disabled={ctrl.settingsBusy}
                onPress={() => void ctrl.reloadSettings()}
              />
              {snapshot?.settingsError ? (
                <SettingsAction
                  label={t("settingsState.reset")}
                  actionLabel={
                    ctrl.settingsAction === "reset"
                      ? t("settingsState.resetting")
                      : t("settingsState.reset")
                  }
                  disabled={ctrl.settingsBusy}
                  onPress={() => void ctrl.resetSettings()}
                />
              ) : null}
            </SettingsCard>
          ) : null}

          {snapshot?.discoveryError ? (
            <Callout
              tone="warning"
              title={t("overview.discoveryErrorTitle")}
              message={formatDiagnostic(snapshot.discoveryError, translate)}
              action={{
                label: t("overview.retry"),
                icon: "refresh-cw",
                onPress: ctrl.refreshAll,
              }}
              theme={theme}
            />
          ) : null}

          {firstMasked ? (
            <Callout
              tone="warning"
              title={t("overview.maskedBannerTitle")}
              message={maskedMessage}
              action={{
                label: t("overview.maskedBannerAction", {
                  provider: resolveProviderLabel(firstMasked.status, translate),
                }),
                icon: "eye",
                onPress: () => ctrl.openProvider(firstMasked.provider),
              }}
              theme={theme}
            />
          ) : null}

          <SettingsSection
            title={t("overview.title")}
            trailing={
              <ActionButton
                variant="ghost"
                icon="refresh-cw"
                label={
                  ctrl.isRefreshing
                    ? t("overview.refreshing")
                    : statusQuery.isError || currentConfig.isError
                      ? t("overview.retry")
                      : t("overview.refresh")
                }
                disabled={ctrl.isRefreshing}
                busy={ctrl.isRefreshing}
                onPress={ctrl.refreshAll}
                theme={theme}
              />
            }
          >
            <SettingsCard>
              <SettingsSelect<AutoSyncMode>
                label={t("overview.autoSyncLabel")}
                hint={autoSyncHint}
                value={autoSyncMode}
                options={[
                  { label: t("autoSyncModes.off"), value: "off" },
                  { label: t("autoSyncModes.preview"), value: "preview" },
                  { label: t("autoSyncModes.apply"), value: "apply" },
                ]}
                disabled={ctrl.settingsBusy || ctrl.savingGlobal}
                onValueChange={(mode) => void ctrl.setAutoSyncMode(mode)}
              />

              <SettingsSwitch
                label={t("overview.autoRefreshLabel")}
                hint={
                  autoRefreshEnabled
                    ? t("overview.autoRefreshHintOn")
                    : t("overview.autoRefreshHintOff")
                }
                value={autoRefreshEnabled}
                disabled={ctrl.settingsBusy || ctrl.savingGlobal}
                onValueChange={(next) => void ctrl.setAutoRefreshEnabled(next)}
              />

              <SettingsSelect<string>
                label={t("overview.defaultRefreshIntervalLabel")}
                hint={t("overview.defaultRefreshIntervalHint")}
                value={String(defaultRefreshIntervalSec)}
                options={intervalOptions}
                disabled={ctrl.settingsBusy || ctrl.savingGlobal}
                onValueChange={(next) => {
                  const parsed = Number.parseInt(next, 10);
                  if (!Number.isNaN(parsed)) {
                    void ctrl.setDefaultRefreshIntervalSec(parsed);
                  }
                }}
              />

              <SettingsRow label={t("overview.quickActionsLabel")}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <ActionButton
                    icon="eye"
                    label={previewAllPending ? t("overview.previewing") : t("overview.previewAll")}
                    variant="secondary"
                    compact={layout.compact}
                    disabled={ctrl.fileSyncActionsDisabled}
                    busy={previewAllPending}
                    onPress={() => ctrl.requestPreview()}
                    theme={theme}
                  />
                  <ActionButton
                    icon="refresh-cw"
                    label={syncAllPending ? t("overview.syncing") : t("overview.syncAll")}
                    variant="primary"
                    compact={layout.compact}
                    disabled={ctrl.fileSyncActionsDisabled}
                    busy={syncAllPending}
                    onPress={() => ctrl.requestSync()}
                    theme={theme}
                  />
                  <ActionButton
                    icon="refresh-cw"
                    label={
                      refreshAllPending
                        ? t("overview.refreshingDiscovery")
                        : t("overview.refreshDiscoveryAll")
                    }
                    variant="secondary"
                    compact={layout.compact}
                    disabled={ctrl.discoveryActionsDisabled}
                    busy={refreshAllPending}
                    onPress={() => ctrl.requestRefresh()}
                    theme={theme}
                  />
                </View>
              </SettingsRow>

              {statusQuery.isError && !snapshot ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <Callout
                    tone="danger"
                    message={t("overview.statusErrorMessage", {
                      error: errorMessage(statusQuery.error, translate),
                    })}
                    theme={theme}
                  />
                </View>
              ) : statusQuery.isError && snapshot ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}>
                  <Callout
                    tone="warning"
                    message={`${t("overview.statusErrorMessage", {
                      error: errorMessage(statusQuery.error, translate),
                    })} ${t("overview.statusStaleHint")}`}
                    theme={theme}
                  />
                </View>
              ) : null}

              {operation.isError ? (
                <SettingsRow
                  label={t("results.operationErrorTitle")}
                  error={errorMessage(operation.error, translate)}
                  hint={t("results.operationErrorHint")}
                />
              ) : null}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection
            title={t("roster.title")}
            info={<Text style={mutedTextStyle}>{t("roster.info")}</Text>}
          >
            <ProviderRoster
              roster={roster}
              pendingBatch={ctrl.pendingBatch}
              catalogLoading={currentConfig.isPending}
              savingProviderId={ctrl.savingProviderId}
              settingsBusy={ctrl.settingsBusy}
              syncPending={syncAllPending}
              onOpenProvider={(provider) => ctrl.openProvider(provider)}
              onToggleProvider={(provider, enabled) =>
                void ctrl.saveProvider(provider, { enabled })
              }
              onApplyPendingBatch={() => ctrl.requestSync()}
              onDismissPendingBatch={ctrl.dismissPendingBatch}
              onRefresh={ctrl.refreshAll}
              theme={theme}
            />
          </SettingsSection>

          <ProviderDetailModal
            row={openRow}
            formats={snapshot?.formats ?? []}
            platform={snapshot?.platform ?? "linux"}
            autoSyncMode={autoSyncMode}
            defaultRefreshIntervalSec={defaultRefreshIntervalSec}
            activeTab={openRow ? ctrl.activeTabFor(openRow.provider) : "current"}
            catalogLoading={currentConfig.isPending}
            catalogError={currentConfig.isError ? errorMessage(currentConfig.error, translate) : undefined}
            savingThisProvider={Boolean(openRow && ctrl.savingProviderId === openRow.provider)}
            settingsBusy={ctrl.settingsBusy}
            operationBusy={ctrl.operationBusy}
            previewPending={Boolean(openRow && ctrl.isPendingOperation("preview", openRow.provider))}
            syncPending={Boolean(openRow && ctrl.isPendingOperation("sync", openRow.provider))}
            refreshPending={Boolean(openRow && ctrl.isPendingOperation("refresh", openRow.provider))}
            clearingOverride={Boolean(openRow && ctrl.isClearingOverride(openRow.provider))}
            applyingManualEdits={Boolean(openRow && ctrl.isApplyingManualEdits(openRow.provider))}
            inlineConfirm={singleConfirm}
            inlineClearConfirm={Boolean(openRow && ctrl.pendingClearProvider === openRow.provider)}
            locale={locale}
            theme={theme}
            onClose={ctrl.closeProvider}
            onSelectTab={(tab) => {
              if (openRow) ctrl.setTabFor(openRow.provider, tab);
            }}
            onToggleEnabled={(enabled) => {
              if (openRow) void ctrl.saveProvider(openRow.provider, { enabled });
            }}
            onSaveSource={(patch) =>
              openRow ? ctrl.saveProvider(openRow.provider, patch) : Promise.resolve(false)
            }
            onSaveAndSync={(patch) =>
              openRow ? ctrl.saveProviderAndSync(openRow.provider, patch) : Promise.resolve(false)
            }
            onResetSource={() =>
              openRow ? ctrl.resetProviderToAuto(openRow.provider) : Promise.resolve(false)
            }
            onPreview={() => {
              if (openRow) ctrl.requestPreview(openRow.provider);
            }}
            onSync={(options) => {
              if (openRow) ctrl.requestSync(openRow.provider, options);
            }}
            onRefresh={() => {
              if (openRow) ctrl.requestRefresh(openRow.provider);
            }}
            onRequestClearOverride={() => {
              if (openRow) ctrl.requestClearOverride(openRow.provider);
            }}
            onConfirmClearOverride={() => ctrl.confirmClearOverride(true)}
            onCancelClearOverride={ctrl.cancelClearOverride}
            onConfirmSync={ctrl.confirmPendingSync}
            onPreviewBeforeConfirm={ctrl.previewBeforeConfirming}
            onCancelConfirm={ctrl.cancelConfirmation}
            onRetryCatalog={ctrl.refreshAll}
            onSaveCustomModel={(model, originalId) =>
              openRow
                ? ctrl.saveCustomModel(openRow.provider, model, { originalId })
                : Promise.resolve(false)
            }
            onDeleteOrHideModel={(model) =>
              openRow ? ctrl.deleteOrHideModel(openRow.provider, model) : Promise.resolve(false)
            }
            onRestoreHiddenModel={(model) =>
              openRow ? ctrl.restoreHiddenModel(openRow.provider, model) : Promise.resolve(false)
            }
            onRestoreAllHiddenModels={() =>
              openRow ? ctrl.restoreAllHiddenModels(openRow.provider) : Promise.resolve(false)
            }
            onReapplyManualEdits={() =>
              openRow ? ctrl.reapplyManualCatalogEdits(openRow.provider) : Promise.resolve(false)
            }
            onSearchModelsDev={ctrl.queryModelsDev}
          />

          <Modal
            open={Boolean(batchConfirm)}
            onOpenChange={(open) => {
              if (!open) ctrl.cancelConfirmation();
            }}
            title={t("confirm.title")}
          >
            <Modal.Content>
              {batchConfirm ? (
                <View style={{ gap: 14 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 20 }}>
                    {batchConfirm.evaluation.reason === "unpreviewed"
                      ? t("confirm.unpreviewedBatch")
                      : [
                          batchConfirm.evaluation.removed > 0
                            ? t("confirm.destructiveBody", {
                                removed: batchConfirm.evaluation.removed,
                              })
                            : null,
                          batchConfirm.evaluation.clearsOverlay
                            ? t("confirm.clearsOverlayNote")
                            : null,
                          batchConfirm.evaluation.emptiesCatalog
                            ? t("confirm.emptiesCatalogNote")
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                  </Text>
                  <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                    <ActionButton
                      label={t("confirm.cancel")}
                      variant="ghost"
                      onPress={ctrl.cancelConfirmation}
                      theme={theme}
                    />
                    {batchConfirm.evaluation.reason === "unpreviewed" ? (
                      <ActionButton
                        icon="eye"
                        label={t("confirm.previewFirst")}
                        variant="secondary"
                        onPress={ctrl.previewBeforeConfirming}
                        theme={theme}
                      />
                    ) : null}
                    <ActionButton
                      icon="check"
                      label={t("confirm.confirmApply")}
                      variant="primary"
                      onPress={ctrl.confirmPendingSync}
                      theme={theme}
                    />
                  </View>
                </View>
              ) : null}
            </Modal.Content>
          </Modal>
        </>
      )}
    </View>
  );
}
