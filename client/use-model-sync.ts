import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { previewRpc, statusRpc, syncRpc } from "../shared/rpc";
import {
  enabledProviders,
  modelSyncSettings,
  type ModelSyncPreferences,
  type SyncProvider,
} from "../shared/settings";
import { errorMessage, summarizeOperationToast, type OperationResult } from "./format";
import { messages } from "./messages";

export type OperationRequest = {
  kind: "preview" | "sync";
  provider?: SyncProvider;
};

const STATUS_POLL_MS = 3000;

export function useModelSyncController(hostId: string) {
  const { t, locale } = useTranslation(messages);
  const toast = useToast();
  const settings = useSettings(modelSyncSettings);
  const getStatus = useRpc(statusRpc);
  const preview = useRpc(previewRpc);
  const sync = useRpc(syncRpc);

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

  const operation = useMutation({
    mutationFn: async ({ kind, provider }: OperationRequest): Promise<OperationResult> => {
      const input = provider ? { provider } : {};
      return kind === "preview"
        ? { kind, data: await preview(input) }
        : { kind, data: await sync(input) };
    },
    retry: false,
    networkMode: "always",
    onSuccess: (result) => {
      const summary = summarizeOperationToast(result);
      toast.show(t(`toast.${summary.key}`), { variant: summary.variant });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
    onSettled: () => {
      actionLock.current = false;
      void status.refetch();
    },
  });

  const busy = settings.saving || settingsAction !== null || operation.isPending;
  const values = settings.status === "ready" ? settings.values : undefined;
  const selected = values ? enabledProviders(values) : [];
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

  async function save(patch: Partial<ModelSyncPreferences>) {
    if (actionLock.current || busy || settings.status !== "ready") return;
    actionLock.current = true;
    setSettingsAction("save");
    setSaveFailed(false);
    setSettingsActionError(null);
    try {
      const saved = await settings.save({ ...settings.values, ...patch }, settings.revision);
      setSaveFailed(!saved);
      if (saved) {
        operation.reset();
        void status.refetch();
        toast.show(t("toast.settingsSaved"), { variant: "success", durationMs: 1800 });
      }
    } catch (error) {
      setSaveFailed(true);
      setSettingsActionError(errorMessage(error));
    } finally {
      actionLock.current = false;
      setSettingsAction(null);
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
      void status.refetch();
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
        void status.refetch();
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
    if (actionLock.current || actionsDisabled || (provider && !values?.[provider])) return;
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

  return {
    t,
    locale,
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
    dismissResult: () => operation.reset(),
  };
}
