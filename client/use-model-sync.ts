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
  previewRpc,
  statusRpc,
  statusSubscription,
  syncRpc,
  type StatusSnapshot,
} from "../shared/rpc";
import {
  modelSyncSettings,
  providerPreferences,
  type AutoSyncMode,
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
  kind: "preview" | "sync";
  provider?: SyncProvider;
};

export interface PendingSyncConfirmation {
  readonly scope: "single" | "batch";
  readonly provider?: SyncProvider;
  readonly evaluation: Extract<SyncConfirmationEvaluation, { required: true }>;
}

export interface ProviderSourcePatch {
  enabled?: boolean;
  /** Pass `null` to reset back to automatic format detection. */
  sourceFormat?: SourceFormatId | null;
  /** Pass `""` or `null` to clear the path override. */
  sourcePath?: string | null;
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

  const [openProviderId, setOpenProviderId] = useState<SyncProvider | null>(null);
  const [activeTabByProvider, setActiveTabByProvider] = useState<Partial<Record<SyncProvider, InspectorTab>>>({});
  const [resultsByProvider, setResultsByProvider] = useState<Partial<Record<SyncProvider, ProviderOperationEntry>>>({});
  const [lastBatchProviders, setLastBatchProviders] = useState<SyncProvider[] | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingSyncConfirmation | null>(null);

  const [settingsAction, setSettingsAction] = useState<"save" | "reload" | "reset" | null>(null);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savingProviderId, setSavingProviderId] = useState<SyncProvider | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [settingsActionError, setSettingsActionError] = useState<string | null>(null);
  const actionLock = useRef(false);

  const statusQueryKey = useMemo(() => ["model-sync", "status", hostId] as const, [hostId]);

  // Live subscription writes directly into the React Query cache so manual refresh / refetch always wins when newer.
  const subscriptionState = useSubscription(statusSubscription, EMPTY_INPUT, (event) => {
    queryClient.setQueryData<StatusSnapshot>(statusQueryKey, event);
  });

  // Initial fetch + manual refresh / disconnected fallback (no 3-second polling!).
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

  // Hydrate cached diffs from server snapshot (e.g. background preview or reopen).
  useEffect(() => {
    if (!snapshot?.lastResults) return;
    setResultsByProvider((prev) => mergeServerCachedResults(prev, snapshot.lastResults));
  }, [snapshot?.lastResults]);

  // Automatically refresh Paseo catalogs whenever server catalogVersion increments.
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
      return kind === "preview"
        ? { kind, data: await preview(input) }
        : { kind, data: await sync(input) };
    },
    retry: false,
    networkMode: "always",
    onSuccess: (result, variables) => {
      const now = Date.now();
      const summary = summarizeOperationToast(result);
      toast.show(t(`toast.${summary.key}`), { variant: summary.variant });

      setResultsByProvider((prev) => {
        const next = { ...prev };
        for (const item of result.data.results) {
          next[item.provider] = {
            kind: result.kind,
            dryRun: result.kind === "preview" ? true : result.data.dryRun,
            result: item,
            updatedAt: now,
          };
        }
        return next;
      });

      if (variables.provider) {
        const target = variables.provider;
        setActiveTabByProvider((prev) => ({ ...prev, [target]: "diff" }));
      } else if (result.kind === "preview") {
        setLastBatchProviders(result.data.results.map((item) => item.provider));
      } else {
        setLastBatchProviders(null);
      }

      if (result.kind === "sync" && !result.data.dryRun) {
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
  const operationBusy = operation.isPending;
  const globalActionsDisabled =
    settingsBusy ||
    operationBusy ||
    !values ||
    roster.activeSyncableIds.length === 0 ||
    (!snapshot && statusQuery.isPending) ||
    Boolean(snapshot?.settingsError) ||
    Boolean(saveError);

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

  async function saveProvider(provider: SyncProvider, patch: ProviderSourcePatch): Promise<boolean> {
    if (settings.status !== "ready") return false;
    const row = roster.all.find((item) => item.provider === provider);
    if (!row || row.status.disabledInPaseo) return false;

    const current = providerPreferences(settings.values, provider) ?? {};
    const nextProvider: ProviderPreferences = { ...current };

    if (patch.enabled !== undefined) {
      nextProvider.enabled = patch.enabled;
    }
    if (patch.sourceFormat !== undefined) {
      if (patch.sourceFormat === null) {
        delete nextProvider.sourceFormat;
      } else {
        nextProvider.sourceFormat = patch.sourceFormat;
        // Binding an explicit format on a catalog-only agent enables syncing by default.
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

    const nextProviders = { ...(settings.values.providers ?? {}) };
    if (
      nextProvider.enabled === undefined &&
      nextProvider.sourceFormat === undefined &&
      nextProvider.sourcePath === undefined
    ) {
      delete nextProviders[provider];
    } else {
      nextProviders[provider] = nextProvider;
    }

    const saved = await persistPreferences({ providers: nextProviders }, { provider });
    if (
      saved &&
      (patch.enabled === false || patch.sourceFormat !== undefined || patch.sourcePath !== undefined)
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

  async function resetProviderToAuto(provider: SyncProvider): Promise<boolean> {
    return saveProvider(provider, { sourceFormat: null, sourcePath: null });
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

  function executeNow(kind: OperationRequest["kind"], provider?: SyncProvider) {
    if (actionLock.current || operationBusy || settingsBusy || !values || Boolean(saveError)) return;
    if (provider) {
      const row = roster.all.find((item) => item.provider === provider);
      if (!row || !row.effectiveEnabled || row.status.disabledInPaseo) return;
    } else if (roster.activeSyncableIds.length === 0) {
      return;
    }
    setPendingConfirmation(null);
    actionLock.current = true;
    operation.mutate({ kind, provider });
  }

  function requestPreview(provider?: SyncProvider) {
    executeNow("preview", provider);
  }

  function requestSync(provider?: SyncProvider, options?: { skipConfirm?: boolean }) {
    const targets = provider ? [provider] : roster.activeSyncableIds;
    if (targets.length === 0) return;
    if (!options?.skipConfirm) {
      const evaluation = evaluateSyncConfirmation(targets, resultsByProvider);
      if (evaluation.required) {
        setPendingConfirmation({
          scope: provider ? "single" : "batch",
          provider,
          evaluation,
        });
        return;
      }
    }
    executeNow("sync", provider);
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

  function activeTabFor(provider: SyncProvider): InspectorTab {
    return activeTabByProvider[provider] ?? "current";
  }

  function setTabFor(provider: SyncProvider, tab: InspectorTab) {
    setActiveTabByProvider((prev) => ({ ...prev, [provider]: tab }));
  }

  function openProvider(provider: SyncProvider, initialTab?: InspectorTab) {
    setPendingConfirmation(null);
    if (initialTab) {
      setTabFor(provider, initialTab);
    }
    setOpenProviderId(provider);
  }

  function closeProvider() {
    setPendingConfirmation((prev) => (prev?.scope === "single" ? null : prev));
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
    settingsBusy,
    savingGlobal,
    savingProviderId,
    operationBusy,
    isRefreshing,
    settingsAction,
    saveError,
    globalActionsDisabled,
    setAutoSyncMode,
    saveProvider,
    resetProviderToAuto,
    reloadSettings,
    resetSettings,
    refreshAll,
    requestPreview,
    requestSync,
    isPendingOperation,
  };
}
