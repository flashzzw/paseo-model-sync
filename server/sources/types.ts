import { basename } from "node:path";
import type { Diagnostic } from "../../shared/diagnostics";
import type { SourceFormatDescriptor } from "../../shared/rpc";
import type { ModelSourceResult } from "./io";

export interface LaunchEntry {
  label?: unknown;
  description?: unknown;
  extends?: unknown;
  command?: unknown;
  env?: unknown;
  enabled?: boolean;
  order?: unknown;
  models?: unknown;
  additionalModels?: unknown;
}

export type SourceLocateContext = {
  home: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  chain: readonly LaunchEntry[];
  overridePath?: string;
};

export type ResolvedSource =
  | {
      origin: "provider" | "daemon" | "default" | "override";
      key: string;
      paths(): Promise<string[]>;
      read(): Promise<ModelSourceResult>;
    }
  | {
      origin: "unresolved";
      key: string;
      error: Diagnostic;
    };

/**
 * Source Format adapter seam: each local agent config format owns its own path discovery,
 * fail-closed command/env validation, file parsing, and PaseoModel mapping.
 */
export interface SourceFormatAdapter {
  readonly descriptor: SourceFormatDescriptor;
  /** Built-in Paseo base provider IDs (including via `extends`) that auto-bind to this format. */
  readonly autoBindBaseProviders?: readonly string[];
  /** Specific provider IDs that auto-bind to this format in automatic mode. */
  readonly autoBindProviderIds?: readonly string[];
  /** Specific provider IDs that bind to this format when the user selects `file-sync` without a `sourceFormat`. */
  readonly fileSyncFallbackProviderIds?: readonly string[];
  locate(context: SourceLocateContext): ResolvedSource;
}

export function launchEnv(
  chain: readonly LaunchEntry[],
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  for (const entry of chain) {
    if (typeof entry.env !== "object" || entry.env === null) continue;
    const env = entry.env as Record<string, unknown>;
    const key = Object.hasOwn(env, name)
      ? name
      : platform === "win32"
        ? Object.keys(env).find((candidate) => candidate.toUpperCase() === name.toUpperCase())
        : undefined;
    if (key === undefined) continue;
    const value = env[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed === "" ? undefined : trimmed;
    }
  }
  return undefined;
}

export function processEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  let raw: string | undefined;
  if (Object.hasOwn(env, name)) {
    raw = env[name];
  } else if (platform === "win32") {
    const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name.toUpperCase());
    raw = key === undefined ? undefined : env[key];
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function launchCommand(chain: readonly LaunchEntry[]): { defined: boolean; argv: string[] } {
  const entry = chain.find((item) => item.command !== undefined);
  if (!entry) return { defined: false, argv: [] };
  const argv = Array.isArray(entry.command)
    ? entry.command.filter((arg): arg is string => typeof arg === "string")
    : [];
  return { defined: true, argv };
}

export function executableName(argv: readonly string[]): string {
  return basename(argv[0] ?? "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}
