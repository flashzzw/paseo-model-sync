import { diag, type Diagnostic } from "../shared/diagnostics";
import { hasPreviewChanges } from "../shared/model";
import type {
  PreviewOutput,
  PreviewProviderResult,
  RefreshOutput,
  RefreshProviderResult,
  RuntimePhase,
  SyncOutput,
  SyncProviderResult,
} from "../shared/rpc";
import { formatDiagnostic, isDiagnosticCode, type TranslateFn } from "./diagnostics";

export type StatusTone = "success" | "warning" | "danger" | "accent" | "muted";

export type OperationResult =
  | { kind: "preview"; data: PreviewOutput }
  | { kind: "sync"; data: SyncOutput }
  | { kind: "refresh"; data: RefreshOutput };

export type ProviderOperationEntry =
  | { kind: "preview"; dryRun: true; result: PreviewProviderResult; updatedAt: number }
  | { kind: "sync"; dryRun: boolean; result: SyncProviderResult; updatedAt: number }
  | { kind: "refresh"; dryRun: false; result: RefreshProviderResult; updatedAt: number };

export type ResultOutcomeKey =
  | "outcomePreview"
  | "outcomeWritten"
  | "outcomeRefreshed"
  | "outcomeUpToDate"
  | "outcomeSkipped"
  | "outcomeError";

export function describeProviderOutcome(entry: ProviderOperationEntry): {
  key: ResultOutcomeKey;
  tone: StatusTone;
  isPreview: boolean;
  isRefresh: boolean;
  hasChanges: boolean;
} {
  const isRefresh = entry.kind === "refresh";
  const isPreview = entry.kind === "preview" || entry.dryRun;
  if (entry.result.status === "error") {
    return { key: "outcomeError", tone: "danger", isPreview, isRefresh, hasChanges: false };
  }
  if (entry.result.status === "skipped") {
    return { key: "outcomeSkipped", tone: "muted", isPreview, isRefresh, hasChanges: false };
  }

  const changed = hasPreviewChanges(entry.result);
  if (isRefresh) {
    return changed
      ? { key: "outcomeRefreshed", tone: "success", isPreview: false, isRefresh: true, hasChanges: true }
      : { key: "outcomeUpToDate", tone: "muted", isPreview: false, isRefresh: true, hasChanges: false };
  }
  if (isPreview) {
    return changed
      ? { key: "outcomePreview", tone: "accent", isPreview: true, isRefresh: false, hasChanges: true }
      : { key: "outcomeUpToDate", tone: "success", isPreview: true, isRefresh: false, hasChanges: false };
  }
  const written = "written" in entry.result && entry.result.written;
  return written
    ? { key: "outcomeWritten", tone: "success", isPreview: false, isRefresh: false, hasChanges: true }
    : { key: "outcomeUpToDate", tone: "muted", isPreview: false, isRefresh: false, hasChanges: false };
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

export function formatRefreshInterval(seconds: number, t: TranslateFn): string {
  if (seconds === 0) return t("intervals.off");
  if (seconds === 60) return t("intervals.every1m");
  if (seconds === 300) return t("intervals.every5m");
  if (seconds === 900) return t("intervals.every15m");
  if (seconds === 1800) return t("intervals.every30m");
  if (seconds === 3600) return t("intervals.every1h");
  if (seconds % 3600 === 0) return t("intervals.customHours", { count: seconds / 3600 });
  if (seconds % 60 === 0) return t("intervals.customMinutes", { count: seconds / 60 });
  return t("intervals.customSeconds", { count: seconds });
}

export function phaseTone(phase: RuntimePhase, enabled: boolean): StatusTone {
  if (!enabled) return "muted";
  switch (phase) {
    case "synced":
    case "refreshed":
      return "success";
    case "preview":
    case "checking":
    case "refreshing":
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
  key:
    | "previewCompleted"
    | "syncWritten"
    | "syncUpToDate"
    | "refreshUpdated"
    | "refreshUpToDate"
    | "operationPartialError";
} {
  const hasError = operation.data.results.some((item) => item.status === "error");
  if (hasError) {
    return { variant: "warning", key: "operationPartialError" };
  }
  if (operation.kind === "refresh") {
    const anyChanged = operation.data.results.some(
      (item) => item.status === "ok" && hasPreviewChanges(item),
    );
    return anyChanged
      ? { variant: "success", key: "refreshUpdated" }
      : { variant: "info", key: "refreshUpToDate" };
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
