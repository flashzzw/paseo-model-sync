import type { AgentSessionConfig, JsonValue } from "@getpaseo/protocol/agent-types";
import {
  normalizeSnapshotModels,
  normalizeSnapshotModes,
  type ProviderSnapshotLike,
} from "../shared/model";
import { providerPreferences, type ModelSyncPreferences } from "../shared/settings";

export interface AgentCreateBeforeRequest {
  config: AgentSessionConfig;
  env?: Record<string, string>;
  metadata?: Record<string, JsonValue>;
}

export interface SessionDefaultsPaseo {
  providers: {
    snapshot(): Promise<ProviderSnapshotLike>;
  };
}

export type SessionDefaultsSettingsState =
  | { status: "ready"; values: ModelSyncPreferences }
  | { status: "error" };

/**
 * Pure resolution of runtime session defaults (`modeId` and `thinkingOptionId`) against live
 * provider capabilities. Never overrides values explicitly supplied by the caller.
 */
export function resolveSessionDefaultsPatch(input: {
  config: AgentSessionConfig;
  preferences: ModelSyncPreferences;
  snapshot: ProviderSnapshotLike | undefined;
}): Pick<AgentSessionConfig, "modeId" | "thinkingOptionId"> | null {
  const { config, preferences, snapshot } = input;
  if (config.internal === true) return null;

  const pref = providerPreferences(preferences, config.provider);
  if (!pref) return null;

  const patch: Pick<AgentSessionConfig, "modeId" | "thinkingOptionId"> = {};

  // 1. Per-provider default permission mode (only when caller left modeId unspecified).
  if (config.modeId === undefined && pref.defaultModeId) {
    const modes = normalizeSnapshotModes(snapshot, config.provider);
    if (modes.some((mode) => mode.id === pref.defaultModeId)) {
      patch.modeId = pref.defaultModeId;
    }
  }

  // 2. Per-model default thinking effort (only when caller left thinkingOptionId unspecified).
  if (
    config.thinkingOptionId === undefined &&
    pref.modelThinkingDefaults &&
    Object.keys(pref.modelThinkingDefaults).length > 0
  ) {
    const models = normalizeSnapshotModels(snapshot, config.provider);
    const effectiveModel =
      config.model !== undefined
        ? models.find((model) => model.id === config.model)
        : models.find((model) => model.isDefault === true) ?? models[0];
    if (effectiveModel && Object.hasOwn(pref.modelThinkingDefaults, effectiveModel.id)) {
      const configuredEffort = pref.modelThinkingDefaults[effectiveModel.id];
      if (
        configuredEffort &&
        effectiveModel.thinkingOptions?.some((option) => option.id === configuredEffort)
      ) {
        patch.thinkingOptionId = configuredEffort;
      }
    }
  }

  return patch.modeId !== undefined || patch.thinkingOptionId !== undefined ? patch : null;
}

/**
 * Creates the `agent.create.before` lifecycle hook handler.
 * Fails open on any settings or snapshot read error so agent creation is never blocked.
 */
export function createSessionDefaultsHook(ports: {
  readSettings(): Promise<SessionDefaultsSettingsState>;
}) {
  return async (
    payload: { request: AgentCreateBeforeRequest },
    context: { paseo: SessionDefaultsPaseo },
  ): Promise<AgentCreateBeforeRequest | void> => {
    const { request } = payload;
    if (request.config.internal === true) return;
    if (request.config.modeId !== undefined && request.config.thinkingOptionId !== undefined) {
      return;
    }

    let preferences: ModelSyncPreferences;
    try {
      const state = await ports.readSettings();
      if (state.status !== "ready") return;
      preferences = state.values;
    } catch {
      return;
    }

    const pref = providerPreferences(preferences, request.config.provider);
    const hasModeDefault = request.config.modeId === undefined && Boolean(pref?.defaultModeId);
    const hasThinkingDefault =
      request.config.thinkingOptionId === undefined &&
      Boolean(pref?.modelThinkingDefaults && Object.keys(pref.modelThinkingDefaults).length > 0);
    if (!hasModeDefault && !hasThinkingDefault) {
      return;
    }

    const snapshot = await context.paseo.providers.snapshot().catch(() => undefined);
    const patch = resolveSessionDefaultsPatch({
      config: request.config,
      preferences,
      snapshot,
    });
    if (!patch) return;

    return {
      ...request,
      config: {
        ...request.config,
        ...patch,
      },
    };
  };
}
