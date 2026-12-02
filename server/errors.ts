import { readFile } from "node:fs/promises";
import type { z } from "zod";

/** Only messages constructed without config values may cross the RPC boundary. */
export class ModelSyncError extends Error {}

export function safeErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ModelSyncError ? error.message : fallback;
}

export function fsErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

export function isMissingFile(error: unknown): boolean {
  return fsErrorCode(error) === "ENOENT";
}

export function formatZodIssues(issues: readonly z.core.$ZodIssue[], rootLabel: string): string {
  return issues
    .map((issue) => `${issue.path.length === 0 ? rootLabel : issue.path.join(".")}: ${issue.message}`)
    .join("; ");
}

export type SafeJsonReadResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

/** Reads and parses a JSON file without leaking file contents or raw parser excerpts in errors. */
export async function readSafeJsonFile(path: string): Promise<SafeJsonReadResult> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    return { ok: false, error: `${path}：无法读取（${fsErrorCode(error) ?? "读取失败"}）` };
  }

  try {
    const json = content.startsWith("\uFEFF") ? content.slice(1) : content;
    return { ok: true, data: JSON.parse(json) as unknown };
  } catch {
    return { ok: false, error: `${path}：JSON 格式无效` };
  }
}
