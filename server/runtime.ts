import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize } from "node:path";
import type { ModelSourceResult } from "../shared/model";
import type { SyncProviderStatus } from "../shared/rpc";
import {
  providerIdSchema,
  providerPreferences,
  SYNC_PROVIDERS,
  syncEnabled,
  type ModelSyncPreferences,
  type SourceProvider,
  type SyncProvider,
} from "../shared/settings";
import { readClaudeSettingsFile } from "./sources/claude";
import { antigravitySettingsPath, readAntigravitySource } from "./sources/antigravity";
import { codexSourcePaths, readCodexCatalog, readCodexSource } from "./sources/codex";

export const PLUGIN_VERSION = "0.3.0";

type Paseo = PluginHandlerContext["paseo"];
type DaemonConfig = Awaited<ReturnType<Paseo["config"]["get"]>>["config"];

interface LaunchConfig {
  label?: unknown;
  extends?: unknown;
  command?: unknown;
  env?: unknown;
  enabled?: boolean;
}

type SourceLocation =
  | { origin: Exclude<SyncProviderStatus["sourceOrigin"], "unresolved">; path: string; format: "json" | "codex-dir" | "codex-toml" }
  | { origin: "unresolved"; error: string };

export interface RuntimeProvider {
  status: Omit<SyncProviderStatus, "runtime">;
  enabled: boolean;
  sourceKey: string;
  paths(): Promise<string[]>;
  read(): Promise<ModelSourceResult>;
}

export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

function launchChain(config: ReadonlyMap<string, LaunchConfig>, provider: SyncProvider): { kind: SourceProvider; chain: LaunchConfig[] } | undefined {
  const seen = new Set<string>();
  const chain: LaunchConfig[] = [];
  let id: string | undefined = provider;
  while (id && !seen.has(id)) {
    seen.add(id);
    const entry = config.get(id);
    if (entry) chain.push(entry);
    const kind = SYNC_PROVIDERS.find((candidate) => candidate === id);
    if (kind) return { kind, chain };
    id = typeof entry?.extends === "string" ? entry.extends : undefined;
  }
}

function launchEnv(chain: LaunchConfig[], name: string): string | undefined {
  for (const entry of chain) {
    if (typeof entry.env !== "object" || entry.env === null) continue;
    const env = entry.env as Record<string, unknown>;
    const key = Object.hasOwn(env, name) ? name : process.platform === "win32"
      ? Object.keys(env).find((candidate) => candidate.toUpperCase() === name)
      : undefined;
    const value = key === undefined ? undefined : env[key];
    if (typeof value === "string") return value;
  }
}

function absoluteSourcePath(value: string, home: string): string | undefined {
  const expanded = value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))
    ? join(home, value.slice(2))
    : value;
  if (!isAbsolute(expanded) || expanded.includes("\0")) return undefined;
  if (process.platform === "win32") {
    // A rooted path without a drive depends on the workspace's drive. Device paths are not files.
    if (!/^(?:[a-z]:[/\\]|[/\\]{2}[^/\\]+[/\\][^/\\])/i.test(expanded) || /^[/\\]{2}[.?][/\\]/.test(expanded)) return undefined;
  }
  return normalize(expanded);
}

function hasSourceChangingArgs(kind: SourceProvider, args: string[]): boolean {
  if (kind === "claude") return args.some((arg) => /^--(settings|setting-sources)(=|$)/.test(arg));
  if (kind !== "codex") return false;
  return args.some((arg, i) => {
    if (/^--profile(=|$)|^-p/.test(arg)) return true;
    const override = arg === "-c" || arg === "--config" ? args[i + 1] : /^(?:-c|--config=)(.*)$/.exec(arg)?.[1];
    return override !== undefined && /^\s*(model_catalog_json|model|model_reasoning_effort)\s*=/.test(override);
  });
}

function locateSource(kind: SourceProvider, chain: LaunchConfig[], override: string | undefined, home: string): SourceLocation {
  if (override !== undefined) {
    const path = absoluteSourcePath(override, home);
    if (!path) return { origin: "unresolved", error: "请指定 daemon 所在主机上的绝对源文件路径" };
    const extension = extname(path).toLowerCase();
    if (kind === "codex" && extension === ".toml") return { origin: "override", path, format: "codex-toml" };
    if (extension === ".json") return { origin: "override", path, format: "json" };
    return { origin: "unresolved", error: kind === "codex" ? "Codex 来源必须是 TOML 或 JSON 文件" : "来源必须是 JSON 文件" };
  }

  const command = chain.find((entry) => entry.command !== undefined)?.command;
  const argv = Array.isArray(command) ? command.filter((arg): arg is string => typeof arg === "string") : [];
  if (hasSourceChangingArgs(kind, argv.slice(1))) {
    return { origin: "unresolved", error: "启动参数覆盖了模型配置，请在 Model Sync 中指定实际源文件" };
  }

  if (kind === "antigravity") return { origin: "default", path: antigravitySettingsPath(home), format: "json" };

  const variable = kind === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const providerDir = launchEnv(chain, variable);
  const configuredDir = providerDir ?? process.env[variable];
  const executable = basename(argv[0] ?? "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  if (providerDir === undefined && command !== undefined && executable !== kind) {
    return { origin: "unresolved", error: `无法从自定义启动命令确定来源，请在 Paseo 中设置 ${variable} 或指定源文件` };
  }
  const directory = configuredDir ? absoluteSourcePath(configuredDir, home) : join(home, `.${kind}`);
  if (!directory) return { origin: "unresolved", error: `${variable} 必须是明确的绝对路径，请修正启动配置或指定源文件` };
  const origin = providerDir ? "provider" : configuredDir ? "daemon" : "default";
  return kind === "claude"
    ? { origin, path: join(directory, "settings.json"), format: "json" }
    : { origin, path: directory, format: "codex-dir" };
}

function bindProvider(kind: SourceProvider, status: Omit<SyncProviderStatus, "runtime" | "sourceOrigin" | "sourceError">, location: SourceLocation, home: string): RuntimeProvider {
  return {
    enabled: status.enabled,
    status: {
      ...status,
      sourceOrigin: location.origin,
      ...(location.origin === "unresolved" ? { sourceError: location.error } : {}),
    },
    sourceKey: JSON.stringify([kind, location]),
    async paths() {
      if (location.origin === "unresolved") return [];
      if (location.format === "codex-dir") return codexSourcePaths(home, location.path);
      if (location.format === "codex-toml") return codexSourcePaths(home, dirname(location.path), location.path);
      return [location.path];
    },
    async read() {
      if (location.origin === "unresolved") return { ok: false, error: location.error };
      switch (kind) {
        case "claude": return readClaudeSettingsFile(location.path);
        case "antigravity": return readAntigravitySource(location.path);
        case "codex":
          if (location.format === "codex-dir") return readCodexSource(home, location.path);
          if (location.format === "codex-toml") return readCodexSource(home, dirname(location.path), location.path);
          return readCodexCatalog(location.path);
      }
    },
  };
}

export async function readRuntime(paseo: Paseo, preferences: ModelSyncPreferences | null): Promise<{
  config: DaemonConfig;
  providers: Map<SyncProvider, RuntimeProvider>;
}> {
  const [{ config }, availability] = await Promise.all([paseo.config.get(), paseo.providers.listAvailable()])
    .catch(() => { throw new Error("无法读取本机 Paseo provider 配置"); });
  if (availability.error) throw new Error("无法读取本机 Paseo provider 状态");
  const home = homedir();
  const overrides = new Map<string, LaunchConfig>(Object.entries(config.providers ?? {}));
  const available = new Set(availability.providers.filter((entry) => entry.available).map((entry) => entry.provider));
  const providers = new Map<SyncProvider, RuntimeProvider>();
  for (const provider of new Set([...SYNC_PROVIDERS, ...overrides.keys(), ...available])) {
    if (!providerIdSchema.safeParse(provider).success || (!available.has(provider) && !overrides.has(provider))) continue;
    const launch = launchChain(overrides, provider);
    if (!launch) continue;
    const { kind, chain } = launch;
    const entry = overrides.get(provider);
    const disabledInPaseo = entry?.enabled === false;
    const override = preferences ? providerPreferences(preferences, provider)?.sourcePath : undefined;
    const label = typeof entry?.label === "string" && entry.label.trim() ? entry.label : undefined;
    providers.set(provider, bindProvider(kind, {
      provider, kind, label, disabledInPaseo, target: "models",
      enabled: Boolean(preferences && !disabledInPaseo && syncEnabled(preferences, provider, kind)),
    }, locateSource(kind, chain, override, home), home));
  }
  return { config, providers };
}
