import { extname } from "node:path";
import { z } from "zod";
import { diag, type Diagnostic } from "../../shared/diagnostics";
import { formatZodIssues, PaseoModelSchema, type PaseoModel } from "../../shared/model";
import { diagnosticError } from "../errors";
import { isRecord, readSafeJsonFile, validateAbsolutePath, type ModelSourceResult } from "./io";
import type { SourceFormatAdapter } from "./types";

const PaseoModelsEnvelopeSchema = z.union([
  z.array(PaseoModelSchema),
  z.object({ models: z.array(PaseoModelSchema) }),
]);

export function parsePaseoJsonModels(raw: unknown): PaseoModel[] {
  const parsed = PaseoModelsEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    const rootLabel = isRecord(raw) ? "catalog" : "models";
    throw diagnosticError("invalid_source_schema", {
      format: "paseo-models-json",
      detail: formatZodIssues(parsed.error.issues, rootLabel),
    });
  }
  return Array.isArray(parsed.data) ? parsed.data : parsed.data.models;
}

export async function readPaseoJsonSource(path: string): Promise<ModelSourceResult> {
  const json = await readSafeJsonFile(path, { jsonc: true });
  if (!json.ok) return { ok: false, error: json.error };

  try {
    return { ok: true, models: parsePaseoJsonModels(json.data), sources: [path] };
  } catch (error) {
    if (error instanceof Error && "diagnostic" in error) {
      const base = (error as { diagnostic: Diagnostic }).diagnostic;
      return { ok: false, error: diag(base.code, { ...base.params, path }) };
    }
    return {
      ok: false,
      error: diag("invalid_source_schema", { format: "paseo-models-json", path, detail: "invalid schema" }),
    };
  }
}

export const paseoModelsJsonSourceAdapter: SourceFormatAdapter = {
  descriptor: {
    id: "paseo-models-json",
    extensions: [".json", ".jsonc"],
    hasDefaultPath: false,
    supportsOverride: true,
    placeholderPosix: "/path/to/models.json",
    placeholderWin32: "C:\\path\\to\\models.json",
  },
  locate({ home, platform, overridePath }) {
    if (overridePath === undefined) {
      return {
        origin: "unresolved",
        key: "paseo-models-json:unresolved:required",
        error: diag("source_path_required", { format: "paseo-models-json" }),
      };
    }

    const path = validateAbsolutePath(overridePath, home, platform);
    if (!path) {
      return { origin: "unresolved", key: "paseo-models-json:unresolved:path", error: diag("source_path_not_absolute") };
    }
    const ext = extname(path).toLowerCase();
    if (ext !== ".json" && ext !== ".jsonc") {
      return {
        origin: "unresolved",
        key: `paseo-models-json:unresolved:ext:${path}`,
        error: diag("source_path_invalid_format", { format: "paseo-models-json", expected: ".json / .jsonc" }),
      };
    }
    return {
      origin: "override",
      key: JSON.stringify(["paseo-models-json", "override", path]),
      paths: async () => [path],
      read: () => readPaseoJsonSource(path),
    };
  },
};
