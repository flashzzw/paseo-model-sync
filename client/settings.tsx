import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { SYNC_PROVIDERS, targetFor, type SyncTarget } from "../shared/settings";
import { ProviderCard } from "./components/provider-card";
import { OperationResultsSection } from "./components/result-section";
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
    settings,
    status,
    operation,
    values,
    selected,
    busy,
    settingsAction,
    saveError,
    actionsDisabled,
    save,
    reloadSettings,
    resetSettings,
    run,
    isPendingOperation,
    dismissResult,
  } = controller;
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const mutedTextStyle = {
    color: theme.colors.foregroundMuted,
    fontSize: 13,
    lineHeight: 19,
  };

  const targetOptions: readonly { label: string; value: SyncTarget }[] = [
    { label: t("targets.additionalModels"), value: "additionalModels" },
    { label: t("targets.models"), value: "models" },
  ];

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

  const runtimeByProvider = new Map(
    status.data?.providers.map((item) => [item.provider, item]) ?? [],
  );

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
                  status.isFetching
                    ? t("overview.refreshing")
                    : status.isError
                      ? t("overview.retry")
                      : t("overview.refresh")
                }
                disabled={status.isFetching}
                busy={status.isFetching}
                onPress={() => void status.refetch()}
                theme={theme}
              />
            }
          >
            <SettingsCard>
              <SettingsRow label={t("overview.stateRowLabel")} hint={overviewState.hint}>
                <StatusBadge
                  label={
                    status.isPending ? t("overview.statusLoading") : overviewState.label
                  }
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

          {operation.data ? (
            <OperationResultsSection
              key={operation.submittedAt}
              operation={operation.data}
              compact={layout.compact}
              onDismiss={dismissResult}
              theme={theme}
            />
          ) : null}

          <SettingsSection
            title={t("providersSection.title")}
            info={<Text style={mutedTextStyle}>{t("providersSection.info")}</Text>}
          >
            <View style={{ gap: layout.compact ? 12 : 14 }}>
              {SYNC_PROVIDERS.map((provider) => {
                const statusEntry = runtimeByProvider.get(provider);
                const enabled = settings.values[provider];
                const target = targetFor(settings.values, provider);
                return (
                  <ProviderCard
                    key={provider}
                    provider={provider}
                    enabled={enabled}
                    target={target}
                    dryRun={settings.values.dryRun}
                    runtime={statusEntry?.runtime}
                    busy={busy}
                    actionsDisabled={actionsDisabled}
                    previewPending={isPendingOperation("preview", provider)}
                    syncPending={isPendingOperation("sync", provider)}
                    compact={layout.compact}
                    theme={theme}
                    onToggle={(nextEnabled) => void save({ [provider]: nextEnabled })}
                    onPreview={() => run("preview", provider)}
                    onSync={() => run("sync", provider)}
                  />
                );
              })}
            </View>
          </SettingsSection>

          <SettingsSection title={t("advanced.title")}>
            <SettingsCard>
              <SettingsAction
                label={t("advanced.targetActionLabel")}
                hint={t("advanced.targetActionHint")}
                actionLabel={advancedOpen ? t("advanced.collapse") : t("advanced.expand")}
                onPress={() => setAdvancedOpen((open) => !open)}
              />
              {advancedOpen ? (
                <>
                  <SettingsSelect<SyncTarget>
                    label={t("advanced.claudeTargetLabel")}
                    hint={t("advanced.claudeTargetHint")}
                    value={settings.values.claudeTarget}
                    options={targetOptions}
                    disabled={busy}
                    onValueChange={(claudeTarget) => void save({ claudeTarget })}
                  />
                  <SettingsSelect<SyncTarget>
                    label={t("advanced.codexTargetLabel")}
                    hint={t("advanced.codexTargetHint")}
                    value={settings.values.codexTarget}
                    options={targetOptions}
                    disabled={busy}
                    onValueChange={(codexTarget) => void save({ codexTarget })}
                  />
                  <SettingsRow
                    label={t("advanced.switchNoteLabel")}
                    hint={t("advanced.switchNoteHint")}
                  />
                </>
              ) : null}
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </View>
  );
}
