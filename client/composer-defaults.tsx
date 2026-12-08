import {
  type PluginComposerItemProps,
  useComposer,
  usePaseo,
  useSettings,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  findSnapshotEntry,
  normalizeSnapshotModels,
  normalizeSnapshotModes,
  type ProviderSnapshotLike,
} from "../shared/model";
import {
  modelSyncSettings,
  providerPreferences,
  type ModelSyncPreferences,
} from "../shared/settings";

export function isProviderSnapshotReady(
  snapshot: ProviderSnapshotLike | undefined,
  provider: string | null,
): boolean {
  if (!snapshot || !provider) return false;
  const entry = findSnapshotEntry(snapshot, provider);
  if (!entry) return false;
  return entry.status !== "loading";
}

export function resolveDraftDefaultMode(input: {
  provider: string | null;
  currentMode: string | null;
  preferences: ModelSyncPreferences;
  snapshot: ProviderSnapshotLike;
}): string | null {
  const { provider, currentMode, preferences, snapshot } = input;
  if (!provider) return null;
  const target = providerPreferences(preferences, provider)?.defaultModeId;
  if (!target || target === currentMode) return null;
  const modes = normalizeSnapshotModes(snapshot, provider);
  if (!modes.some((mode) => mode.id === target)) return null;
  return target;
}

export function resolveDraftEffectiveModelId(
  provider: string | null,
  model: string | null,
  snapshot: ProviderSnapshotLike | undefined,
): string | null {
  if (!provider) return null;
  if (model) return model;
  if (!snapshot) return null;
  const models = normalizeSnapshotModels(snapshot, provider);
  return (models.find((item) => item.isDefault === true) ?? models[0])?.id ?? null;
}

export function resolveDraftDefaultThinking(input: {
  provider: string | null;
  model: string | null;
  currentThinking: string | null;
  preferences: ModelSyncPreferences;
  snapshot: ProviderSnapshotLike;
}): string | null {
  const { provider, model, currentThinking, preferences, snapshot } = input;
  if (!provider) return null;
  const defaults = providerPreferences(preferences, provider)?.modelThinkingDefaults;
  if (!defaults || Object.keys(defaults).length === 0) return null;
  const models = normalizeSnapshotModels(snapshot, provider);
  const found = model
    ? models.find((item) => item.id === model)
    : models.find((item) => item.isDefault === true) ?? models[0];
  if (!found || !Object.hasOwn(defaults, found.id)) return null;
  const target = defaults[found.id];
  if (!target || target === currentThinking) return null;
  if (!found.thinkingOptions?.some((option) => option.id === target)) return null;
  return target;
}

/**
 * Headless composer item that applies per-provider default permission mode and per-model default
 * thinking effort in `"draft"` and `"new-workspace"` composers when initialized or when the user
 * switches host/provider/model. Never interferes with running `"agent"` sessions or manual overrides.
 */
export function ComposerSessionDefaults({ host }: PluginComposerItemProps) {
  const composer = useComposer();
  const isDraftLike = composer.context === "draft" || composer.context === "new-workspace";
  const paseo = usePaseo();
  const settings = useSettings(modelSyncSettings);

  const snapshotQuery = useQuery({
    queryKey: ["model-sync", "provider-snapshot", host.id],
    queryFn: () => paseo.providers.snapshot(),
    enabled: isDraftLike && settings.status === "ready",
    staleTime: 30_000,
    retry: false,
    networkMode: "always",
  });

  const appliedModeKeyRef = useRef<string | null>(null);
  const appliedThinkingKeyRef = useRef<string | null>(null);

  const preferences = settings.status === "ready" ? settings.values : undefined;
  const snapshot = snapshotQuery.data;
  const provider = composer.agent.provider;
  const model = composer.agent.model;
  const currentMode = composer.agent.mode;
  const currentThinking = composer.agent.thinking;
  const configuredDefaultMode =
    preferences && provider ? providerPreferences(preferences, provider)?.defaultModeId ?? "" : "";
  const effectiveModelId = resolveDraftEffectiveModelId(provider, model, snapshot);
  const configuredThinkingDefault =
    preferences && provider && effectiveModelId
      ? providerPreferences(preferences, provider)?.modelThinkingDefaults?.[effectiveModelId] ?? ""
      : "";

  useEffect(() => {
    if (!isDraftLike || !provider) {
      appliedModeKeyRef.current = null;
      return;
    }
    if (!preferences || !snapshot || !isProviderSnapshotReady(snapshot, provider)) return;

    const key = `${host.id}::${provider}::${configuredDefaultMode}`;
    if (appliedModeKeyRef.current === key) return;
    appliedModeKeyRef.current = key;

    const targetMode = resolveDraftDefaultMode({
      provider,
      currentMode,
      preferences,
      snapshot,
    });
    if (targetMode) {
      void composer.setMode(targetMode).catch(() => undefined);
    }
  }, [
    isDraftLike,
    host.id,
    preferences,
    snapshot,
    provider,
    configuredDefaultMode,
    currentMode,
    composer,
  ]);

  useEffect(() => {
    if (!isDraftLike || !provider) {
      appliedThinkingKeyRef.current = null;
      return;
    }
    if (!preferences || !snapshot || !isProviderSnapshotReady(snapshot, provider)) return;
    if (!effectiveModelId) return;

    const key = `${host.id}::${provider}::${effectiveModelId}::${configuredThinkingDefault}`;
    if (appliedThinkingKeyRef.current === key) return;
    appliedThinkingKeyRef.current = key;

    const targetThinking = resolveDraftDefaultThinking({
      provider,
      model,
      currentThinking,
      preferences,
      snapshot,
    });
    if (targetThinking) {
      void composer.setThinking(targetThinking).catch(() => undefined);
    }
  }, [
    isDraftLike,
    host.id,
    preferences,
    snapshot,
    provider,
    model,
    effectiveModelId,
    configuredThinkingDefault,
    currentThinking,
    composer,
  ]);

  return null;
}
