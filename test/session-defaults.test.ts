import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import { describe, expect, it } from "vitest";
import {
  isProviderSnapshotReady,
  resolveDraftDefaultMode,
  resolveDraftDefaultThinking,
  resolveDraftEffectiveModelId,
} from "../client/composer-defaults";
import type { ProviderSnapshotLike } from "../shared/model";
import { modelSyncSettings } from "../shared/settings";
import {
  createSessionDefaultsHook,
  resolveSessionDefaultsPatch,
} from "../server/session-defaults";

const sampleSnapshot: ProviderSnapshotLike = {
  entries: [
    {
      provider: "claude",
      modes: [
        { id: "default", label: "Default", description: "Ask before edits" },
        { id: "plan", label: "Plan", description: "Read-only planning" },
        { id: "bypassPermissions", label: "Bypass Permissions" },
      ],
      defaultModeId: "default",
      models: [
        {
          id: "claude-opus",
          label: "Opus",
          isDefault: true,
          thinkingOptions: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
            { id: "max", label: "Max" },
          ],
        },
        {
          id: "claude-sonnet",
          label: "Sonnet",
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "high", label: "High", isDefault: true },
          ],
        },
      ],
    },
    {
      provider: "antigravity",
      modes: [
        { id: "default", label: "Default" },
        { id: "full-access", label: "Full Access" },
      ],
      defaultModeId: "default",
      models: [
        {
          id: "gemini-pro",
          label: "Gemini Pro",
          isDefault: true,
          thinkingOptions: [
            { id: "low", label: "Low", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  ],
};

function baseConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: "claude",
    cwd: "/tmp/project",
    ...overrides,
  };
}

describe("resolveSessionDefaultsPatch", () => {
  it("injects defaultModeId and per-model thinkingOptionId when caller leaves them unspecified", () => {
    const preferences = modelSyncSettings.schema.parse({
      providers: {
        claude: {
          defaultModeId: "plan",
          modelThinkingDefaults: {
            "claude-opus": "max",
            "claude-sonnet": "low",
          },
        },
      },
    });

    // Explicit model matches its configured thinking default.
    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig({ model: "claude-sonnet" }),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toEqual({
      modeId: "plan",
      thinkingOptionId: "low",
    });

    // Omitted model falls back to provider's default model.
    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig(),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toEqual({
      modeId: "plan",
      thinkingOptionId: "max",
    });
  });

  it("never overrides explicit modeId or thinkingOptionId passed by caller", () => {
    const preferences = modelSyncSettings.schema.parse({
      providers: {
        claude: {
          defaultModeId: "plan",
          modelThinkingDefaults: { "claude-opus": "max" },
        },
      },
    });

    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig({ modeId: "bypassPermissions", thinkingOptionId: "medium" }),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();

    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig({ modeId: "bypassPermissions" }),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toEqual({ thinkingOptionId: "max" });
  });

  it("skips internal sessions completely", () => {
    const preferences = modelSyncSettings.schema.parse({
      providers: {
        claude: {
          defaultModeId: "bypassPermissions",
          modelThinkingDefaults: { "claude-opus": "max" },
        },
      },
    });

    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig({ internal: true }),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();
  });

  it("drops configured defaults that are not present in the live provider snapshot", () => {
    const preferences = modelSyncSettings.schema.parse({
      providers: {
        claude: {
          defaultModeId: "removed-mode",
          modelThinkingDefaults: { "claude-opus": "ultra-invalid" },
        },
      },
    });

    expect(
      resolveSessionDefaultsPatch({
        config: baseConfig(),
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();
  });
});

describe("createSessionDefaultsHook", () => {
  it("returns modified request for discovery-refresh providers without touching env/metadata", async () => {
    const preferences = modelSyncSettings.schema.parse({
      providers: {
        antigravity: {
          defaultModeId: "full-access",
          modelThinkingDefaults: { "gemini-pro": "high" },
        },
      },
    });
    const hook = createSessionDefaultsHook({
      readSettings: async () => ({ status: "ready", values: preferences }),
    });

    const result = await hook(
      {
        request: {
          config: baseConfig({ provider: "antigravity" }),
          env: { FOO: "bar" },
          metadata: { tag: "v1" },
        },
      },
      { paseo: { providers: { snapshot: async () => sampleSnapshot } } },
    );

    expect(result).toEqual({
      config: {
        provider: "antigravity",
        cwd: "/tmp/project",
        modeId: "full-access",
        thinkingOptionId: "high",
      },
      env: { FOO: "bar" },
      metadata: { tag: "v1" },
    });
  });

  it("fails open when settings or provider snapshot reads fail", async () => {
    const failingSettingsHook = createSessionDefaultsHook({
      readSettings: async () => {
        throw new Error("boom");
      },
    });
    expect(
      await failingSettingsHook(
        { request: { config: baseConfig() } },
        { paseo: { providers: { snapshot: async () => sampleSnapshot } } },
      ),
    ).toBeUndefined();

    const preferences = modelSyncSettings.schema.parse({
      providers: { claude: { defaultModeId: "plan" } },
    });
    const hook = createSessionDefaultsHook({
      readSettings: async () => ({ status: "ready", values: preferences }),
    });
    expect(
      await hook(
        { request: { config: baseConfig() } },
        {
          paseo: {
            providers: {
              snapshot: async () => {
                throw new Error("daemon offline");
              },
            },
          },
        },
      ),
    ).toBeUndefined();
  });
});

describe("client composer default resolvers", () => {
  const preferences = modelSyncSettings.schema.parse({
    providers: {
      claude: {
        defaultModeId: "plan",
        modelThinkingDefaults: {
          "claude-opus": "max",
          "claude-sonnet": "invalid-effort",
        },
      },
    },
  });

  it("resolves valid defaultModeId and rejects unreported or already-selected modes", () => {
    expect(
      resolveDraftDefaultMode({
        provider: "claude",
        currentMode: "default",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBe("plan");
    expect(
      resolveDraftDefaultMode({
        provider: "claude",
        currentMode: "plan",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();
    expect(
      resolveDraftDefaultMode({
        provider: "codex",
        currentMode: "default",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();
  });

  it("resolves valid per-model thinking effort, falls back to default model when model is null, and checks snapshot readiness", () => {
    expect(
      resolveDraftDefaultThinking({
        provider: "claude",
        model: "claude-opus",
        currentThinking: "medium",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBe("max");
    expect(
      resolveDraftDefaultThinking({
        provider: "claude",
        model: "claude-opus",
        currentThinking: "max",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();
    // model === null represents the provider's default model (claude-opus).
    expect(resolveDraftEffectiveModelId("claude", null, sampleSnapshot)).toBe("claude-opus");
    expect(
      resolveDraftDefaultThinking({
        provider: "claude",
        model: null,
        currentThinking: "medium",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBe("max");
    expect(
      resolveDraftDefaultThinking({
        provider: "claude",
        model: "claude-sonnet",
        currentThinking: "high",
        preferences,
        snapshot: sampleSnapshot,
      }),
    ).toBeNull();

    expect(isProviderSnapshotReady(sampleSnapshot, "claude")).toBe(true);
    expect(isProviderSnapshotReady(sampleSnapshot, "unknown")).toBe(false);
    expect(
      isProviderSnapshotReady(
        { entries: [{ provider: "claude", status: "loading", modes: [], models: [] }] },
        "claude",
      ),
    ).toBe(false);
  });
});
