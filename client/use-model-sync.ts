import { usePaseo, useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { previewRpc, statusRpc, syncRpc } from "../shared/rpc";
import {
  modelSyncSettings,
  type ModelSyncPreferences,
  providerPreferences,
  type ProviderPreferences,
  type SyncProvider,
} from "../shared/settings";
import { parseAllProviderCatalogs } from "./catalog";
import {
  errorMessage,
  summarizeOperationToast,
  type OperationResult,
  type ProviderOperationEntry,
} from "./format";
import { messages } from "./messages";

export type OperationRequest = {
  kind: "preview" | "sync";
  provider?: SyncProvider;
};

export type InspectorTab = "current" | "diff";

export interface BatchOperationSummary {
  kind: "preview" | "sync";
  dryRun: boolean;
  providers: SyncProvider[];
  submittedAt: number;
}

const STATUS_POLL_MS = 3000;

type ProviderPreferencePatch = Partial<ProviderPreferences>;

export function useModelSyncController(hostId: string) {
  const { t, locale } = useTranslation(messages);
  const toast = useToast();
  const paseo = usePaseo();
  const settings = useSettings(modelSyncSettings);
  const getStatus = useRpc(statusRpc);
  const preview = useRpc(previewRpc);
  const sync = useRpc(syncRpc);

  const [selectedProvider, setSelectedProvider] = useState<SyncProvider>();
  const [activeTab, setActiveTab] = useState<InspectorTab>("current");
  const [resultsByProvider, setResultsByProvider] = useState<
    Partial<Record<SyncProvider, ProviderOperationEntry>>
  >({});
  const [lastBatch, setLastBatch] = useState<BatchOperationSummary | null>(null);

  const [settingsAction, setSettingsAction] = useState<"save" | "reload" | "reset" | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [settingsActionError, setSettingsActionError] = useState<string | null>(null);
  // A synchronous lock also catches two rapid taps before React renders pending state.
  const actionLock = useRef(false);

  const status = useQuery({
    queryKey: ["model-sync", "status", hostId],
    queryFn: () => getStatus({}),
    refetchInterval: STATUS_POLL_MS,
    retry: false,
    networkMode: "always",
  });
  const providers = status.data?.providers ?? [];
  const providerIds = useMemo(
    () => providers.map((provider) => provider.provider),
    [providers],
  );

  useEffect(() => {
    if (providers.length === 0) return;
    setSelectedProvider((current) =>
      providers.some((provider) => provider.provider === current)
        ? current
        : providers[0]!.provider,
    );
  }, [providers]);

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

  // When background auto-sync finishes a write, refresh Paseo's current model catalog automatically.
  const refetchCurrentConfig = currentConfig.refetch;
  const refetchProviderSnapshot = providerSnapshot.refetch;
  const syncedSignature = status.data?.providers
    .map((item) => `${item.provider}:${item.runtime?.lastSyncedAt ?? ""}`)
    .join("|");
  const lastSyncedSignatureRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!syncedSignature) return;
    const prev = lastSyncedSignatureRef.current;
    lastSyncedSignatureRef.current = syncedSignature;
    if (prev !== undefined && prev !== syncedSignature) {
      void refetchCurrentConfig();
      void refetchProviderSnapshot();
    }
  }, [syncedSignature, refetchCurrentConfig, refetchProviderSnapshot]);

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
            dryRun: result.data.dryRun,
            result: item,
            updatedAt: now,
          };
        }
        return next;
      });

      if (variables.provider) {
        setSelectedProvider(variables.provider);
        setActiveTab("diff");
      } else {
        const providers = result.data.results.map((item) => item.provider);
        setLastBatch({
          kind: result.kind,
          dryRun: result.data.dryRun,
          providers,
          submittedAt: now,
        });
        if (providers.length > 0) {
          setActiveTab("diff");
        }
      }

      if (result.kind === "sync" && !result.data.dryRun) {
        void currentConfig.refetch();
        void providerSnapshot.refetch();
      }
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
    onSettled: () => {
      actionLock.current = false;
      void status.refetch();
    },
  });

  const catalogs = useMemo(
    () => parseAllProviderCatalogs(currentConfig.data, providerSnapshot.data, providerIds),
    [currentConfig.data, providerIds, providerSnapshot.data],
  );

  const busy = settings.saving || settingsAction !== null || operation.isPending;
  const values = settings.status === "ready" ? settings.values : undefined;
  const selected = providers
    .filter((provider) => provider.enabled && !provider.disabledInPaseo)
    .map((provider) => provider.provider);
  const saveError =
    settings.saveError ??
    settingsActionError ??
    (saveFailed ? t("settingsState.saveFailedFallback") : null);
  const actionsDisabled =
    busy ||
    !values ||
    selected.length === 0 ||
    status.isPending ||
    status.isError ||
    Boolean(status.data?.settingsError) ||
    Boolean(saveError);

  const isRefreshing =
    status.isFetching || currentConfig.isFetching || providerSnapshot.isFetching;

  function refreshAll() {
    void status.refetch();
    void currentConfig.refetch();
    void providerSnapshot.refetch();
  }

  async function save(patch: Partial<ModelSyncPreferences>): Promise<boolean> {
    if (actionLock.current || busy || settings.status !== "ready") return false;
    actionLock.current = true;
    setSettingsAction("save");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      const saved = await settings.save({ ...settings.values, ...patch }, settings.revision);
      setSaveFailed(!saved);
      if (saved) {
        operation.reset();
        setLastBatch(null);
        void status.refetch();
        toast.show(t("toast.settingsSaved"), { variant: "success", durationMs: 1800 });
      }
      return saved;
    } catch (error) {
      setSaveFailed(true);
      setSettingsActionError(errorMessage(error));
      return false;
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  async function saveProvider(
    provider: SyncProvider,
    patch: ProviderPreferencePatch,
  ): Promise<void> {
    if (busy || settings.status !== "ready") return;
    const providerStatus = providers.find((item) => item.provider === provider);
    if (!providerStatus || providerStatus.disabledInPaseo) return;

    const current = providerPreferences(settings.values, provider) ?? {};
    const nextProvider: ProviderPreferences = { ...current };
    if (patch.enabled !== undefined) {
      nextProvider.enabled = patch.enabled;
    }
    if (patch.sourcePath !== undefined) {
      const sourcePath = patch.sourcePath.trim();
      if (sourcePath) {
        nextProvider.sourcePath = sourcePath;
      } else {
        delete nextProvider.sourcePath;
      }
    }

    const saved = await save({
      providers: {
        ...(settings.values.providers ?? {}),
        [provider]: nextProvider,
      },
    });
    if (saved && (patch.enabled === false || patch.sourcePath !== undefined)) {
      setResultsByProvider((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
    }
  }

  async function reloadSettings() {
    if (actionLock.current || busy) return;
    actionLock.current = true;
    setSettingsAction("reload");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      await settings.reload();
      refreshAll();
    } catch (error) {
      setSettingsActionError(errorMessage(error));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  async function resetSettings() {
    if (actionLock.current || busy) return;
    actionLock.current = true;
    setSettingsAction("reset");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      const ok = await settings.reset();
      if (ok) {
        operation.reset();
        setLastBatch(null);
        setResultsByProvider({});
        refreshAll();
        toast.show(t("toast.settingsReset"), { variant: "info" });
      } else {
        setSaveFailed(true);
      }
    } catch (error) {
      setSettingsActionError(errorMessage(error));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
    }
  }

  function run(kind: OperationRequest["kind"], provider?: SyncProvider) {
    const providerCanRun =
      provider !== undefined &&
      providers.some(
        (item) => item.provider === provider && item.enabled && !item.disabledInPaseo,
      );
    if (actionLock.current || actionsDisabled || (provider && !providerCanRun)) return;
    if (kind === "sync" && values?.dryRun) return;
    actionLock.current = true;
    operation.mutate({ kind, provider });
  }

  function isPendingOperation(kind: OperationRequest["kind"], provider?: SyncProvider): boolean {
    return (
      operation.isPending &&
      operation.variables?.kind === kind &&
      operation.variables.provider === provider
    );
  }

  function inspectProviderDiff(provider: SyncProvider) {
    setSelectedProvider(provider);
    setActiveTab("diff");
  }

  return {
    t,
    locale,
    settings,
    status,
    currentConfig,
    providerSnapshot,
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
    dismissBatch: () => setLastBatch(null),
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
  };
}
