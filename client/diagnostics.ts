import { DIAGNOSTIC_CODES, type Diagnostic, type DiagnosticCode } from "../shared/diagnostics";

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

const KNOWN_FORMAT_KEYS = new Set([
  "claude-settings",
  "codex",
  "opencode",
  "pi",
  "omp",
  "antigravity-magpie",
  "paseo-models-json",
]);

const DIAGNOSTIC_CODE_SET = new Set<string>(DIAGNOSTIC_CODES);

export function isDiagnosticCode(value: string): value is DiagnosticCode {
  return DIAGNOSTIC_CODE_SET.has(value);
}

export function formatSourceFormatLabel(formatId: string, t: TranslateFn): string {
  if (!KNOWN_FORMAT_KEYS.has(formatId)) return formatId;
  try {
    return t(`formats.${formatId}`);
  } catch {
    return formatId;
  }
}

export function formatDiagnostic(diagnostic: Diagnostic, t: TranslateFn): string {
  const params: Record<string, string | number> = { ...(diagnostic.params ?? {}) };
  if (typeof params.format === "string") {
    params.format = formatSourceFormatLabel(params.format, t);
  }
  try {
    return t(`diagnostics.${diagnostic.code}`, params);
  } catch {
    const details = Object.values(params)
      .map((value) => String(value).trim())
      .filter((value) => value !== "")
      .join(" · ");
    return details ? `${diagnostic.code}: ${details}` : diagnostic.code;
  }
}
