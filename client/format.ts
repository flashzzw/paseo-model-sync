import { diffCounts, MODEL_DIFF_FIELDS, type ModelDiffField } from "../shared/model";
import type {
  PreviewOutput,
  PreviewProviderResult,
  RuntimePhase,
  SyncOutput,
  SyncProviderResult,
} from "../shared/rpc";

export { diffCounts };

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
  const hasChanges =
    entry.result.added.length > 0 ||
    entry.result.changed.length > 0 ||
    entry.result.removed.length > 0 ||
    Boolean(entry.result.reordered) ||
    Boolean(entry.result.clearsAdditionalModels);

  if (isPreview) {
    return hasChanges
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

/**
 * Keeps optional change details from older daemon payloads behind nullish checks.
 * Preview results describe future writes, while applied results describe completed writes.
 */
export function resultChangeNotices(
  result: object & { reordered?: boolean; clearsAdditionalModels?: boolean },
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

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

export function isModelDiffField(field: string): field is ModelDiffField {
  return (MODEL_DIFF_FIELDS as readonly string[]).includes(field);
}

export function summarizeOperationToast(
  operation: OperationResult,
): { variant: "success" | "info" | "warning"; key: "previewCompleted" | "syncWritten" | "syncUpToDate" | "operationPartialError" } {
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
