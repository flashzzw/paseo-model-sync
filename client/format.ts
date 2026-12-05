import { diag, type Diagnostic } from "../shared/diagnostics";
import { hasPreviewChanges } from "../shared/model";
import type {
  PreviewOutput,
  PreviewProviderResult,
  RuntimePhase,
  SyncOutput,
  SyncProviderResult,
} from "../shared/rpc";
import { formatDiagnostic, isDiagnosticCode, type TranslateFn } from "./diagnostics";

export type StatusTone = "success" | "warning" | "danger" | "accent" | "muted";

export type OperationResult =
  | { kind: "preview"; data: PreviewOutput }
  | { kind: "sync"; data: SyncOutput };

export interface ProviderOperationEntry {
  kind: "preview" | "sync";
  dryRun: boolean;
  result: PreviewProviderResult | SyncProviderResult;
  updatedAt: number;
}

export type ResultOutcomeKey =
  | "outcomePreview"
  | "outcomeWritten"
  | "outcomeUpToDate"
  | "outcomeSkipped"
  | "outcomeError";

export function describeProviderOutcome(entry: ProviderOperationEntry): {
  key: ResultOutcomeKey;
  tone: StatusTone;
  isPreview: boolean;
  hasChanges: boolean;
} {
  const isPreview = entry.kind === "preview" || entry.dryRun;
  if (entry.result.status === "error") {
    return { key: "outcomeError", tone: "danger", isPreview, hasChanges: false };
  }
  if (entry.result.status === "skipped") {
    return { key: "outcomeSkipped", tone: "muted", isPreview, hasChanges: false };
  }

  const changed = hasPreviewChanges(entry.result);
  if (isPreview) {
    return changed
      ? { key: "outcomePreview", tone: "accent", isPreview: true, hasChanges: true }
      : { key: "outcomeUpToDate", tone: "success", isPreview: true, hasChanges: false };
  }
  const written = "written" in entry.result && entry.result.written;
  return written
    ? { key: "outcomeWritten", tone: "success", isPreview: false, hasChanges: true }
    : { key: "outcomeUpToDate", tone: "muted", isPreview: false, hasChanges: false };
}

export type ResultChangeNotice =
  | "cleanupPreview"
  | "cleanupApplied"
  | "reorderedPreview"
  | "reorderedApplied";

export function resultChangeNotices(
  result: { reordered?: boolean; clearsAdditionalModels?: boolean },
  preview: boolean,
): ResultChangeNotice[] {
  const notices: ResultChangeNotice[] = [];
  if (result.clearsAdditionalModels) {
    notices.push(preview ? "cleanupPreview" : "cleanupApplied");
  }
  if (result.reordered) {
    notices.push(preview ? "reorderedPreview" : "reorderedApplied");
  }
  return notices;
}

export function errorMessage(error: unknown, t?: TranslateFn): string {
  if (t && error && typeof error === "object" && "diagnostic" in error) {
    const candidate = (error as { diagnostic?: unknown }).diagnostic;
    if (
      candidate &&
      typeof candidate === "object" &&
      "code" in candidate &&
      typeof (candidate as { code?: unknown }).code === "string" &&
      isDiagnosticCode((candidate as { code: string }).code)
    ) {
      return formatDiagnostic(candidate as Diagnostic, t);
    }
  }
  const raw = error instanceof Error ? error.message : String(error);
  if (t) {
    const trimmed = raw.trim();
    if (isDiagnosticCode(trimmed)) {
      return formatDiagnostic(diag(trimmed), t);
    }
  }
  return raw;
}

/** Compact locale-aware timestamp: HH:mm:ss for today, MM/DD HH:mm for earlier days. */
export function formatTimestamp(
  value: string | undefined,
  locale: string,
  now: Date = new Date(),
): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }

  return date.toLocaleString(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function phaseTone(phase: RuntimePhase, enabled: boolean): StatusTone {
  if (!enabled) return "muted";
  switch (phase) {
    case "synced":
      return "success";
    case "preview":
    case "checking":
    case "waiting":
      return "accent";
    case "paused":
      return "warning";
    case "error":
      return "danger";
    case "idle":
      return "muted";
  }
}

export function summarizeOperationToast(
  operation: OperationResult,
): {
  variant: "success" | "info" | "warning";
  key: "previewCompleted" | "syncWritten" | "syncUpToDate" | "operationPartialError";
} {
  const hasError = operation.data.results.some((item) => item.status === "error");
  if (hasError) {
    return { variant: "warning", key: "operationPartialError" };
  }
  if (operation.kind === "preview" || operation.data.dryRun) {
    return { variant: "info", key: "previewCompleted" };
  }
  const anyWritten = operation.data.results.some(
    (item) => item.status === "ok" && "written" in item && item.written,
  );
  return anyWritten
    ? { variant: "success", key: "syncWritten" }
    : { variant: "info", key: "syncUpToDate" };
}
