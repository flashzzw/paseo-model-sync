import {
  usePaseo,
  useRpc,
  useSettings,
  useSubscription,
  useTranslation,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  clearOverrideRpc,
  previewRpc,
  refreshRpc,
  statusRpc,
  statusSubscription,
  syncRpc,
  type ClearOverrideOutput,
  type StatusSnapshot,
} from "../shared/rpc";
import {
  modelSyncSettings,
  providerPreferences,
  type AutoSyncMode,
  type CatalogStrategy,
  type ModelSortMode,
  type ModelSyncPreferences,
  type ProviderPreferences,
  type SourceFormatId,
  type SyncProvider,
} from "../shared/settings";
import { parseAllProviderCatalogs } from "./catalog";
import type { TranslateFn } from "./diagnostics";
import {
  errorMessage,
  summarizeOperationToast,
  type OperationResult,
  type ProviderOperationEntry,
} from "./format";
import { messages } from "./messages";
import {
  deriveWorkspaceRoster,
  evaluateSyncConfirmation,
  mergeServerCachedResults,
  summarizePendingBatchPreview,
  type SyncConfirmationEvaluation,
} from "./workspace-state";

export type InspectorTab = "current" | "diff";

export type OperationRequest = {
  kind: "preview" | "sync" | "refresh";
  provider?: SyncProvider;
};

export interface PendingSyncConfirmation {
  readonly scope: "single" | "batch";
  readonly provider?: SyncProvider;
  readonly evaluation: Extract<SyncConfirmationEvaluation, { required: true }>;
}

export interface ProviderSourcePatch {
  enabled?: boolean;
  /** Pass `null` to revert to automatic strategy selection. */
  strategy?: CatalogStrategy | null;
  /** Pass `null` to reset back to automatic format detection. */
  sourceFormat?: SourceFormatId | null;
  /** Pass `""` or `null` to clear the path override. */
  sourcePath?: string | null;
  /** Pass `null` to inherit the global `defaultRefreshIntervalSec`. */
  refreshIntervalSec?: number | null;
  /** Pass `null` to revert to default watchPaths; pass `[]` to disable trigger file watching. */
  watchPaths?: string[] | null;
  /** Pass `null` to revert to `"source"` ordering. */
  modelSortMode?: ModelSortMode | null;
  /** Pass `null` or `[]` to clear custom ordering. */
  modelOrder?: string[] | null;
  /** Pass `null` or `{}` to clear all per-model thinking overrides. */
  modelThinkingDefaults?: Record<string, string> | null;
  /** Pass `null` to follow Paseo's built-in default mode. */
  defaultModeId?: string | null;
}

const EMPTY_INPUT: Record<string, never> = {};

export function useModelSyncController(hostId: string) {
  const { t, locale } = useTranslation(messages);
  const translate = t as TranslateFn;
  const toast = useToast();
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  const settings = useSettings(modelSyncSettings);
  const getStatus = useRpc(statusRpc);
  const preview = useRpc(previewRpc);
  const sync = useRpc(syncRpc);
  const refresh = useRpc(refreshRpc);
  const clearOverride = useRpc(clearOverrideRpc);

  const [openProviderId, setOpenProviderId] = useState<SyncProvider | null>(null);
  const [activeTabByProvider, setActiveTabByProvider] = useState<Partial<Record<SyncProvider, InspectorTab>>>({});
  const [resultsByProvider, setResultsByProvider] = useState<Partial<Record<SyncProvider, ProviderOperationEntry>>>({});
  const [lastBatchProviders, setLastBatchProviders] = useState<SyncProvider[] | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingSyncConfirmation | null>(null);
  const [pendingClearProvider, setPendingClearProvider] = useState<SyncProvider | null>(null);

  const [settingsAction, setSettingsAction] = useState<"save" | "reload" | "reset" | null>(null);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savingProviderId, setSavingProviderId] = useState<SyncProvider | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [settingsActionError, setSettingsActionError] = useState<string | null>(null);
  const actionLock = useRef(false);

  const statusQueryKey = useMemo(() => ["model-sync", "status", hostId] as const, [hostId]);

  const subscriptionState = useSubscription(statusSubscription, EMPTY_INPUT, (event) => {
    queryClient.setQueryData<StatusSnapshot>(statusQueryKey, event);
  });

  const statusQuery = useQuery({
    queryKey: statusQueryKey,
    queryFn: () => getStatus(EMPTY_INPUT),
    retry: false,
    networkMode: "always",
  });

  const snapshot = statusQuery.data;
  const providerIds = useMemo(
    () => (snapshot?.providers ?? []).map((item) => item.provider),
    [snapshot?.providers],
  );

  const currentConfig = useQuery({
    queryKey: ["model-sync", "paseo-config", hostId],
    queryFn: async () => (await paseo.config.get()).config,
    retry: false,
    networkMode: "always",
  });

  const providerSnapshot = useQuery({
    queryKey: ["model-sync", "provider-snapshot", hostId],
    queryFn: () => paseo.providers.snapshot(),
    retry: false,
    networkMode: "always",
  });

  useEffect(() => {
    if (!snapshot?.lastResults) return;
    setResultsByProvider((prev) => mergeServerCachedResults(prev, snapshot.lastResults));
  }, [snapshot?.lastResults]);

  const refetchCurrentConfig = currentConfig.refetch;
  const refetchProviderSnapshot = providerSnapshot.refetch;
  const lastCatalogVersionRef = useRef<number | undefined>(undefined);
  const catalogVersion = snapshot?.catalogVersion;
  useEffect(() => {
    if (catalogVersion === undefined) return;
    const prev = lastCatalogVersionRef.current;
    lastCatalogVersionRef.current = catalogVersion;
    if (prev !== undefined && prev !== catalogVersion) {
      void refetchCurrentConfig();
      void refetchProviderSnapshot();
    }
  }, [catalogVersion, refetchCurrentConfig, refetchProviderSnapshot]);

  const operation = useMutation({
    mutationFn: async ({ kind, provider }: OperationRequest): Promise<OperationResult> => {
      const input = provider ? { provider } : {};
      if (kind === "preview") {
        return { kind, data: await preview(input) };
      }
      if (kind === "sync") {
        return { kind, data: await sync(input) };
      }
      return { kind, data: await refresh(input) };
    },
    retry: false,
    networkMode: "always",
    onSuccess: (result, variables) => {
      const now = Date.now();
      const summary = summarizeOperationToast(result);
      toast.show(t(`toast.${summary.key}`), { variant: summary.variant });

      setResultsByProvider((prev) => {
        const next = { ...prev };
        if (result.kind === "preview") {
          for (const item of result.data.results) {
            next[item.provider] = { kind: "preview", dryRun: true, result: item, updatedAt: now };
          }
        } else if (result.kind === "sync") {
          for (const item of result.data.results) {
            next[item.provider] = {
              kind: "sync",
              dryRun: result.data.dryRun,
              result: item,
              updatedAt: now,
            };
          }
        } else {
          for (const item of result.data.results) {
            next[item.provider] = { kind: "refresh", dryRun: false, result: item, updatedAt: now };
          }
        }
        return next;
      });

      if (variables.provider) {
        const target = variables.provider;
        setActiveTabByProvider((prev) => ({ ...prev, [target]: "diff" }));
      } else if (result.kind === "preview") {
        setLastBatchProviders(result.data.results.map((item) => item.provider));
      } else if (result.kind === "sync") {
        setLastBatchProviders(null);
      }

      if (
        (result.kind === "sync" && !result.data.dryRun) ||
        result.kind === "refresh"
      ) {
        void currentConfig.refetch();
        void providerSnapshot.refetch();
      }
    },
    onError: (error) => {
      toast.error(errorMessage(error, translate));
    },
    onSettled: () => {
      actionLock.current = false;
      if (subscriptionState.status !== "live") {
        void statusQuery.refetch();
      }
    },
  });

  const clearOverrideMutation = useMutation({
    mutationFn: async ({
      provider,
      refreshAfter,
    }: {
      provider: SyncProvider;
      refreshAfter: boolean;
    }): Promise<ClearOverrideOutput> => clearOverride({ provider, refresh: refreshAfter }),
    retry: false,
    networkMode: "always",
    onSuccess: (result, variables) => {
      const now = Date.now();
      if (result.status === "error") {
        toast.error(errorMessage({ diagnostic: result.error }, translate));
        return;
      }
      if (result.status === "skipped") {
        toast.show(errorMessage({ diagnostic: result.reason }, translate), { variant: "info" });
        return;
      }

      if (result.refreshResult) {
        setResultsByProvider((prev) => ({
          ...prev,
          [variables.provider]: {
            kind: "refresh",
            dryRun: false,
            result: result.refreshResult!,
            updatedAt: now,
          },
        }));
        setActiveTabByProvider((prev) => ({ ...prev, [variables.provider]: "diff" }));
        if (result.refreshResult.status === "error") {
          toast.show(t("toast.overrideClearedRefreshFailed"), { variant: "warning" });
        } else {
          toast.show(t("toast.overrideClearedRefreshed"), { variant: "success" });
        }
      } else if (result.written) {
        setResultsByProvider((prev) => {
          if (!prev[variables.provider]) return prev;
          const next = { ...prev };
          delete next[variables.provider];
          return next;
        });
        toast.show(t("toast.overrideCleared"), { variant: "success" });
      } else {
        toast.show(t("toast.overrideAlreadyClear"), { variant: "info" });
      }

      void currentConfig.refetch();
      void providerSnapshot.refetch();
    },
    onError: (error) => {
      toast.error(errorMessage(error, translate));
    },
    onSettled: () => {
      actionLock.current = false;
      setPendingClearProvider(null);
      if (subscriptionState.status !== "live") {
        void statusQuery.refetch();
      }
    },
  });

  const catalogs = useMemo(
    () => parseAllProviderCatalogs(currentConfig.data, providerSnapshot.data, providerIds),
    [currentConfig.data, providerIds, providerSnapshot.data],
  );

  const values = settings.status === "ready" ? settings.values : undefined;

  const roster = useMemo(
    () => deriveWorkspaceRoster(snapshot, values, catalogs, resultsByProvider),
    [snapshot, values, catalogs, resultsByProvider],
  );

  const pendingBatch = useMemo(
    () => summarizePendingBatchPreview(lastBatchProviders, resultsByProvider),
    [lastBatchProviders, resultsByProvider],
  );

  const saveError =
    settings.saveError ??
    settingsActionError ??
    (saveFailed ? t("settingsState.saveFailedFallback") : null);

  const settingsBusy = settings.saving || settingsAction !== null;
  const operationBusy = operation.isPending || clearOverrideMutation.isPending;

  const commonDisabled =
    settingsBusy ||
    operationBusy ||
    !values ||
    (!snapshot && statusQuery.isPending) ||
    Boolean(snapshot?.settingsError) ||
    Boolean(saveError);

  const fileSyncActionsDisabled = commonDisabled || roster.activeFileSyncIds.length === 0;
  const discoveryActionsDisabled = commonDisabled || roster.activeDiscoveryRefreshIds.length === 0;

  const isRefreshing =
    statusQuery.isFetching || currentConfig.isFetching || providerSnapshot.isFetching;

  function refreshAll() {
    void statusQuery.refetch();
    void currentConfig.refetch();
    void providerSnapshot.refetch();
  }

  async function persistPreferences(
    patch: Partial<ModelSyncPreferences>,
    options?: { provider?: SyncProvider; silentToast?: boolean },
  ): Promise<boolean> {
    if (actionLock.current || settingsBusy || settings.status !== "ready") return false;
    actionLock.current = true;
    setSettingsAction("save");
    if (options?.provider) {
      setSavingProviderId(options.provider);
    } else {
      setSavingGlobal(true);
    }
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      const saved = await settings.save({ ...settings.values, ...patch }, settings.revision);
      setSaveFailed(!saved);
      if (saved) {
        operation.reset();
        if (subscriptionState.status !== "live") {
          void statusQuery.refetch();
        }
        if (!options?.silentToast) {
          toast.show(t("toast.settingsSaved"), { variant: "success", durationMs: 1800 });
        }
      }
      return saved;
    } catch (error) {
      setSaveFailed(true);
      setSettingsActionError(errorMessage(error, translate));
      return false;
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
      setSavingGlobal(false);
      setSavingProviderId(null);
    }
  }

  async function setAutoSyncMode(autoSyncMode: AutoSyncMode): Promise<void> {
    await persistPreferences({ autoSyncMode });
  }

  async function setAutoRefreshEnabled(autoRefreshEnabled: boolean): Promise<void> {
    await persistPreferences({ autoRefreshEnabled });
  }

  async function setDefaultRefreshIntervalSec(defaultRefreshIntervalSec: number): Promise<void> {
    await persistPreferences({ defaultRefreshIntervalSec });
  }

  async function saveProvider(provider: SyncProvider, patch: ProviderSourcePatch): Promise<boolean> {
    if (settings.status !== "ready") return false;
    const row = roster.all.find((item) => item.provider === provider);
    if (!row || row.status.disabledInPaseo) return false;

    const current = providerPreferences(settings.values, provider) ?? {};
    const nextProvider: ProviderPreferences = { ...current };

    if (patch.enabled !== undefined) {
      nextProvider.enabled = patch.enabled;
    }
    if (patch.strategy !== undefined) {
      if (patch.strategy === null) {
        delete nextProvider.strategy;
      } else {
        nextProvider.strategy = patch.strategy;
        if (
          nextProvider.enabled === undefined &&
          row.effectiveStrategy === "inspect-only" &&
          patch.strategy !== "inspect-only"
        ) {
          nextProvider.enabled = true;
        }
      }
    }
    if (patch.sourceFormat !== undefined) {
      if (patch.sourceFormat === null) {
        delete nextProvider.sourceFormat;
      } else {
        nextProvider.sourceFormat = patch.sourceFormat;
        if (nextProvider.enabled === undefined && !row.status.syncable) {
          nextProvider.enabled = true;
        }
      }
    }
    if (patch.sourcePath !== undefined) {
      const trimmed = patch.sourcePath?.trim() ?? "";
      if (trimmed) {
        nextProvider.sourcePath = trimmed;
      } else {
        delete nextProvider.sourcePath;
      }
    }
    if (patch.refreshIntervalSec !== undefined) {
      if (patch.refreshIntervalSec === null) {
        delete nextProvider.refreshIntervalSec;
      } else {
        nextProvider.refreshIntervalSec = patch.refreshIntervalSec;
      }
    }
    if (patch.watchPaths !== undefined) {
      if (patch.watchPaths === null) {
        delete nextProvider.watchPaths;
      } else {
        nextProvider.watchPaths = [...patch.watchPaths];
      }
    }
    if (patch.modelSortMode !== undefined) {
      if (patch.modelSortMode === null || patch.modelSortMode === "source") {
        delete nextProvider.modelSortMode;
      } else {
        nextProvider.modelSortMode = patch.modelSortMode;
      }
    }
    if (patch.modelOrder !== undefined) {
      if (patch.modelOrder === null) {
        delete nextProvider.modelOrder;
      } else {
        const seen = new Set<string>();
        const cleaned: string[] = [];
        for (const item of patch.modelOrder) {
          const trimmed = item.trim();
          if (!trimmed || seen.has(trimmed)) continue;
          seen.add(trimmed);
          cleaned.push(trimmed);
        }
        if (cleaned.length > 0) {
          nextProvider.modelOrder = cleaned;
        } else {
          delete nextProvider.modelOrder;
        }
      }
    }
    if (patch.modelThinkingDefaults !== undefined) {
      if (patch.modelThinkingDefaults === null) {
        delete nextProvider.modelThinkingDefaults;
      } else {
        const cleaned: Record<string, string> = {};
        for (const [modelId, effort] of Object.entries(patch.modelThinkingDefaults)) {
          const k = modelId.trim();
          const v = effort.trim();
          if (k && v) cleaned[k] = v;
        }
        if (Object.keys(cleaned).length > 0) {
          nextProvider.modelThinkingDefaults = cleaned;
        } else {
          delete nextProvider.modelThinkingDefaults;
        }
      }
    }
    if (patch.defaultModeId !== undefined) {
      const trimmed = patch.defaultModeId?.trim() ?? "";
      if (trimmed) {
        nextProvider.defaultModeId = trimmed;
      } else {
        delete nextProvider.defaultModeId;
      }
    }

    const nextProviders = { ...(settings.values.providers ?? {}) };
    if (
      nextProvider.enabled === undefined &&
      nextProvider.strategy === undefined &&
      nextProvider.sourceFormat === undefined &&
      nextProvider.sourcePath === undefined &&
      nextProvider.refreshIntervalSec === undefined &&
      nextProvider.watchPaths === undefined &&
      nextProvider.modelSortMode === undefined &&
      nextProvider.modelOrder === undefined &&
      nextProvider.modelThinkingDefaults === undefined &&
      nextProvider.defaultModeId === undefined
    ) {
      delete nextProviders[provider];
    } else {
      nextProviders[provider] = nextProvider;
    }

    const saved = await persistPreferences({ providers: nextProviders }, { provider });
    if (
      saved &&
      (patch.enabled === false ||
        patch.strategy !== undefined ||
        patch.sourceFormat !== undefined ||
        patch.sourcePath !== undefined ||
        patch.watchPaths !== undefined ||
        patch.modelSortMode !== undefined ||
        patch.modelOrder !== undefined ||
        patch.modelThinkingDefaults !== undefined)
    ) {
      setResultsByProvider((prev) => {
        if (!prev[provider]) return prev;
        const next = { ...prev };
        delete next[provider];
        return next;
      });
    }
    return saved;
  }

  async function saveProviderAndSync(provider: SyncProvider, patch: ProviderSourcePatch): Promise<boolean> {
    const saved = await saveProvider(provider, patch);
    if (!saved) return false;
    const row = roster.all.find((item) => item.provider === provider);
    if (row && row.effectiveStrategy === "file-sync" && row.effectiveEnabled && !row.status.disabledInPaseo) {
      // Saving sort/thinking overrides invalidates any prior preview, so route through requestSync
      // with ignoreStaleSaveError (since saveProvider just succeeded) to preserve confirmation safety.
      requestSync(provider, { ignoreStaleSaveError: true, forceUnpreviewed: true });
    }
    return true;
  }

  async function resetProviderToAuto(provider: SyncProvider): Promise<boolean> {
    return saveProvider(provider, {
      strategy: null,
      sourceFormat: null,
      sourcePath: null,
      refreshIntervalSec: null,
      watchPaths: null,
    });
  }

  async function reloadSettings() {
    if (actionLock.current || settingsBusy) return;
    actionLock.current = true;
    setSettingsAction("reload");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      await settings.reload();
      refreshAll();
    } catch (error) {
      setSettingsActionError(errorMessage(error, translate));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  async function resetSettings() {
    if (actionLock.current || settingsBusy) return;
    actionLock.current = true;
    setSettingsAction("reset");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      const ok = await settings.reset();
      if (ok) {
        operation.reset();
        setLastBatchProviders(null);
        setResultsByProvider({});
        setPendingConfirmation(null);
        setPendingClearProvider(null);
        refreshAll();
        toast.show(t("toast.settingsReset"), { variant: "info" });
      } else {
        setSaveFailed(true);
      }
    } catch (error) {
      setSettingsActionError(errorMessage(error, translate));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  function executeNow(
    kind: OperationRequest["kind"],
    provider?: SyncProvider,
    options?: { ignoreStaleSaveError?: boolean },
  ) {
    if (
      actionLock.current ||
      operationBusy ||
      settingsBusy ||
      !values ||
      (!options?.ignoreStaleSaveError && Boolean(saveError))
    ) {
      return;
    }
    if (provider) {
      const row = roster.all.find((item) => item.provider === provider);
      if (!row || !row.effectiveEnabled || row.status.disabledInPaseo) return;
      if (kind === "refresh" && row.effectiveStrategy !== "discovery-refresh") return;
      if ((kind === "preview" || kind === "sync") && row.effectiveStrategy !== "file-sync") return;
    } else if (kind === "refresh") {
      if (roster.activeDiscoveryRefreshIds.length === 0) return;
    } else if (roster.activeFileSyncIds.length === 0) {
      return;
    }
    setPendingConfirmation(null);
    setPendingClearProvider(null);
    actionLock.current = true;
    operation.mutate({ kind, provider });
  }

  function requestPreview(provider?: SyncProvider) {
    executeNow("preview", provider);
  }

  function requestSync(
    provider?: SyncProvider,
    options?: {
      skipConfirm?: boolean;
      ignoreStaleSaveError?: boolean;
      forceUnpreviewed?: boolean;
    },
  ) {
    const targets = provider ? [provider] : roster.activeFileSyncIds;
    if (targets.length === 0) return;
    if (!options?.skipConfirm) {
      const effectiveResults =
        options?.forceUnpreviewed && provider
          ? { ...resultsByProvider, [provider]: undefined }
          : resultsByProvider;
      const evaluation = evaluateSyncConfirmation(targets, effectiveResults);
      if (evaluation.required) {
        setPendingConfirmation({
          scope: provider ? "single" : "batch",
          provider,
          evaluation,
        });
        return;
      }
    }
    executeNow("sync", provider, { ignoreStaleSaveError: options?.ignoreStaleSaveError });
  }

  function requestRefresh(provider?: SyncProvider) {
    executeNow("refresh", provider);
  }

  function requestClearOverride(provider: SyncProvider) {
    if (actionLock.current || operationBusy || settingsBusy || !values || Boolean(saveError)) return;
    setPendingConfirmation(null);
    setPendingClearProvider(provider);
  }

  function confirmClearOverride(refreshAfter = true) {
    if (!pendingClearProvider || actionLock.current || operationBusy || settingsBusy) return;
    const provider = pendingClearProvider;
    actionLock.current = true;
    clearOverrideMutation.mutate({ provider, refreshAfter });
  }

  function cancelClearOverride() {
    setPendingClearProvider(null);
  }

  function confirmPendingSync() {
    if (!pendingConfirmation) return;
    const target = pendingConfirmation.provider;
    executeNow("sync", target);
  }

  function previewBeforeConfirming() {
    if (!pendingConfirmation) return;
    const target = pendingConfirmation.provider;
    executeNow("preview", target);
  }

  function isPendingOperation(kind: OperationRequest["kind"], provider?: SyncProvider): boolean {
    return (
      operation.isPending &&
      operation.variables?.kind === kind &&
      operation.variables.provider === provider
    );
  }

  function isClearingOverride(provider: SyncProvider): boolean {
    return clearOverrideMutation.isPending && clearOverrideMutation.variables?.provider === provider;
  }

  function activeTabFor(provider: SyncProvider): InspectorTab {
    return activeTabByProvider[provider] ?? "current";
  }

  function setTabFor(provider: SyncProvider, tab: InspectorTab) {
    setActiveTabByProvider((prev) => ({ ...prev, [provider]: tab }));
  }

  function openProvider(provider: SyncProvider, initialTab?: InspectorTab) {
    setPendingConfirmation(null);
    setPendingClearProvider(null);
    if (initialTab) {
      setTabFor(provider, initialTab);
    }
    setOpenProviderId(provider);
  }

  function closeProvider() {
    setPendingConfirmation((prev) => (prev?.scope === "single" ? null : prev));
    setPendingClearProvider(null);
    setOpenProviderId(null);
  }

  return {
    t,
    locale,
    settings,
    snapshot,
    statusQuery,
    subscriptionState,
    currentConfig,
    catalogs,
    roster,
    operation,
    values,
    openProviderId,
    openProvider,
    closeProvider,
    activeTabFor,
    setTabFor,
    resultsByProvider,
    pendingBatch,
    dismissPendingBatch: () => setLastBatchProviders(null),
    pendingConfirmation,
    cancelConfirmation: () => setPendingConfirmation(null),
    confirmPendingSync,
    previewBeforeConfirming,
    pendingClearProvider,
    requestClearOverride,
    confirmClearOverride,
    cancelClearOverride,
    isClearingOverride,
    settingsBusy,
    savingGlobal,
    savingProviderId,
    operationBusy,
    isRefreshing,
    settingsAction,
    saveError,
    fileSyncActionsDisabled,
    discoveryActionsDisabled,
    setAutoSyncMode,
    setAutoRefreshEnabled,
    setDefaultRefreshIntervalSec,
    saveProvider,
    saveProviderAndSync,
    resetProviderToAuto,
    reloadSettings,
    resetSettings,
    refreshAll,
    requestPreview,
    requestSync,
    requestRefresh,
    isPendingOperation,
  };
}
