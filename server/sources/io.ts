import { access, readFile } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, win32 } from "node:path";
import { parse as parseToml, type TomlTable } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import type { PaseoModel } from "../../shared/model";
import { fsErrorCode, isMissingFile } from "../errors";

export type ModelSourceResult =
  | { ok: true; models: PaseoModel[]; sources: string[] }
  | { ok: false; error: Diagnostic };

export type SafeParseResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: Diagnostic; missing?: boolean };

export const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;
export const PI_EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const EFFORT_LABELS: Record<string, string> = {
  auto: "Auto",
  default: "Default",
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export function effortLabel(id: string): string {
  return EFFORT_LABELS[id] ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function expandHome(value: string, home: string, platform: NodeJS.Platform = process.platform): string {
  if (value === "~") return home;
  if (value.startsWith("~/")) return platform === "win32" ? win32.join(home, value.slice(2)) : join(home, value.slice(2));
  if (platform === "win32" && value.startsWith("~\\")) return win32.join(home, value.slice(2));
  return value;
}

export function validateAbsolutePath(
  value: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const expanded = expandHome(value, home, platform);
  if (expanded.includes("\0")) return undefined;
  if (platform === "win32") {
    // Reject drive-relative paths (`\foo`) and Win32 device namespaces (`\\.\`, `\\?\`).
    if (!/^(?:[a-z]:[/\\]|[/\\]{2}[^/\\]+[/\\][^/\\])/i.test(expanded) || /^[/\\]{2}[.?][/\\]/.test(expanded)) {
      return undefined;
    }
    return win32.normalize(expanded);
  }
  if (!isAbsolute(expanded)) return undefined;
  return normalize(expanded);
}

/**
 * Strips `//` and `/* ... *\/` comments plus trailing commas outside string literals so JSONC
 * files (OpenCode, Pi, generic JSONC catalogs) parse cleanly via `JSON.parse`.
 */
export function stripJsonc(input: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  let escaped = false;

  while (i < input.length) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === "\"") {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Strip trailing commas before `}` or `]` outside strings.
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let idx = 0; idx < out.length; idx += 1) {
    const ch = out[idx]!;
    if (inString) {
      cleaned += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let look = idx + 1;
      while (look < out.length && /\s/.test(out[look]!)) look += 1;
      if (out[look] === "}" || out[look] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }
  return cleaned;
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readUtf8File(path: string): Promise<{ ok: true; text: string } | { ok: false; error: Diagnostic; missing?: boolean }> {
  try {
    return { ok: true, text: stripBom(await readFile(path, "utf8")) };
  } catch (error) {
    if (isMissingFile(error)) {
      return { ok: false, missing: true, error: diag("file_missing", { path }) };
    }
    const code = fsErrorCode(error);
    return { ok: false, error: diag("file_read_failed", { path, ...(code ? { reason: code } : {}) }) };
  }
}

/** Reads and parses a JSON or JSONC file without leaking file contents or raw parser excerpts. */
export async function readSafeJsonFile(path: string, options?: { jsonc?: boolean }): Promise<SafeParseResult> {
  const file = await readUtf8File(path);
  if (!file.ok) return file;
  try {
    const text = options?.jsonc ? stripJsonc(file.text) : file.text;
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, error: diag("invalid_json", { path }) };
  }
}

/** Reads and parses a TOML file without leaking file contents or raw parser excerpts. */
export async function readSafeTomlFile(path: string): Promise<SafeParseResult<TomlTable>> {
  const file = await readUtf8File(path);
  if (!file.ok) return file;
  try {
    return { ok: true, data: parseToml(file.text) };
  } catch {
    return { ok: false, error: diag("invalid_toml", { path }) };
  }
}

/** Reads and parses a YAML file without leaking file contents or raw parser excerpts. */
export async function readSafeYamlFile(path: string): Promise<SafeParseResult> {
  const file = await readUtf8File(path);
  if (!file.ok) return file;
  try {
    const parsed = parseYaml(file.text, { prettyErrors: false }) as unknown;
    return { ok: true, data: parsed ?? {} };
  } catch {
    return { ok: false, error: diag("invalid_yaml", { path }) };
  }
}

/** Parses `.yml`/`.yaml` via YAML and `.json`/`.jsonc` via JSONC cleanly. */
export async function readSafeStructuredFile(path: string): Promise<SafeParseResult> {
  const ext = extname(path).toLowerCase();
  if (ext === ".yml" || ext === ".yaml") return readSafeYamlFile(path);
  return readSafeJsonFile(path, { jsonc: true });
}
