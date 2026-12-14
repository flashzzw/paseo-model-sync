import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { diag, type Diagnostic } from "../shared/diagnostics";
import {
  buildSuggestedPaseoModel,
  MODELS_DEV_API_URL,
  PRIORITY_MODELS_DEV_PROVIDERS,
  type ModelsDevModelSummary,
  type ModelsDevProviderOption,
} from "../shared/models-dev";
import type { ModelsDevSearchOutput } from "../shared/rpc";
import { unrefTimer } from "./file-monitor";

const CACHE_SCHEMA_VERSION = 1;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_SEARCH_LIMIT = 30;
const MAX_SEARCH_LIMIT = 100;

const PRIORITY_PROVIDER_RANK = new Map<string, number>(
  PRIORITY_MODELS_DEV_PROVIDERS.map((id, index) => [id, index]),
);

interface CompactCachedModel {
  providerId: string;
  providerName: string;
  id: string;
  name: string;
  description?: string;
  family?: string;
  reasoning: boolean;
  effortValues?: string[];
  contextLimit?: number;
  inputLimit?: number;
  outputLimit?: number;
  costInput?: number;
  costOutput?: number;
  modalitiesInput?: string[];
  modalitiesOutput?: string[];
  toolCall?: boolean;
  attachment?: boolean;
  releaseDate?: string;
  status?: string;
}

interface DiskCachePayload {
  version: number;
  fetchedAt: string;
  etag?: string;
  providers: ModelsDevProviderOption[];
  models: CompactCachedModel[];
}

interface LoadedIndex {
  fetchedAt: string;
  fetchedAtMs: number;
  etag?: string;
  providers: ModelsDevProviderOption[];
  models: ModelsDevModelSummary[];
}

export type ModelsDevFetchFn = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: unknown;
  },
) => Promise<Response>;

export interface ModelsDevServiceOptions {
  apiUrl?: string;
  cachePath?: string;
  fetchFn?: ModelsDevFetchFn;
  now?: () => Date;
  ttlMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface ModelsDevSearchInput {
  query?: string;
  provider?: string;
  limit?: number;
  forceRefresh?: boolean;
}

export interface ModelsDevService {
  search(input: ModelsDevSearchInput): Promise<ModelsDevSearchOutput>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value);
}

function nonNegativeNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of value) {
    const str = trimmedString(item);
    if (!str || seen.has(str)) continue;
    seen.add(str);
    list.push(str);
  }
  return list.length > 0 ? list : undefined;
}

function extractEffortValues(raw: unknown): string[] | undefined {
  const entries = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : undefined;
  if (!entries) return undefined;
  const seen = new Set<string>();
  const efforts: string[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "effort" || !Array.isArray(entry.values)) continue;
    for (const value of entry.values) {
      const str = trimmedString(value);
      if (!str || seen.has(str)) continue;
      seen.add(str);
      efforts.push(str);
    }
  }
  return efforts.length > 0 ? efforts : undefined;
}

function sortProviders(providers: ModelsDevProviderOption[]): ModelsDevProviderOption[] {
  return [...providers].sort((a, b) => {
    const rankA = PRIORITY_PROVIDER_RANK.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const rankB = PRIORITY_PROVIDER_RANK.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    if (b.modelCount !== a.modelCount) return b.modelCount - a.modelCount;
    return a.id.localeCompare(b.id);
  });
}

function hydrateModel(compact: CompactCachedModel): ModelsDevModelSummary {
  return {
    ...compact,
    suggestedModel: buildSuggestedPaseoModel({
      id: compact.id,
      name: compact.name,
      description: compact.description,
      effortValues: compact.effortValues,
    }),
  };
}

/**
 * Parses raw `https://models.dev/api.json` payload into compact normalized provider and model arrays.
 */
export function parseModelsDevCatalog(raw: unknown): {
  providers: ModelsDevProviderOption[];
  models: CompactCachedModel[];
} | null {
  if (!isRecord(raw)) return null;

  const providers: ModelsDevProviderOption[] = [];
  const models: CompactCachedModel[] = [];

  for (const [providerKey, providerValue] of Object.entries(raw)) {
    if (!isRecord(providerValue) || !isRecord(providerValue.models)) continue;
    const providerId = trimmedString(providerValue.id) ?? trimmedString(providerKey);
    if (!providerId) continue;
    const providerName = trimmedString(providerValue.name) ?? providerId;

    let providerModelCount = 0;
    for (const [modelKey, modelValue] of Object.entries(providerValue.models)) {
      if (!isRecord(modelValue)) continue;
      const id = trimmedString(modelValue.id) ?? trimmedString(modelKey);
      if (!id) continue;
      const name = trimmedString(modelValue.name) ?? id;
      const description = trimmedString(modelValue.description);
      const family = trimmedString(modelValue.family);
      const reasoning = modelValue.reasoning === true;
      const effortValues = extractEffortValues(modelValue.reasoning_options);
      const limit = isRecord(modelValue.limit) ? modelValue.limit : undefined;
      const cost = isRecord(modelValue.cost) ? modelValue.cost : undefined;
      const modalities = isRecord(modelValue.modalities) ? modelValue.modalities : undefined;
      const contextLimit = positiveInt(limit?.context);
      const inputLimit = positiveInt(limit?.input);
      const outputLimit = positiveInt(limit?.output);
      const costInput = nonNegativeNumber(cost?.input);
      const costOutput = nonNegativeNumber(cost?.output);
      const modalitiesInput = stringList(modalities?.input);
      const modalitiesOutput = stringList(modalities?.output);
      const toolCall = typeof modelValue.tool_call === "boolean" ? modelValue.tool_call : undefined;
      const attachment = typeof modelValue.attachment === "boolean" ? modelValue.attachment : undefined;
      const releaseDate = trimmedString(modelValue.release_date);
      const status = trimmedString(modelValue.status);

      models.push({
        providerId,
        providerName,
        id,
        name,
        ...(description ? { description } : {}),
        ...(family ? { family } : {}),
        reasoning,
        ...(effortValues ? { effortValues } : {}),
        ...(contextLimit !== undefined ? { contextLimit } : {}),
        ...(inputLimit !== undefined ? { inputLimit } : {}),
        ...(outputLimit !== undefined ? { outputLimit } : {}),
        ...(costInput !== undefined ? { costInput } : {}),
        ...(costOutput !== undefined ? { costOutput } : {}),
        ...(modalitiesInput ? { modalitiesInput } : {}),
        ...(modalitiesOutput ? { modalitiesOutput } : {}),
        ...(toolCall !== undefined ? { toolCall } : {}),
        ...(attachment !== undefined ? { attachment } : {}),
        ...(releaseDate ? { releaseDate } : {}),
        ...(status ? { status } : {}),
      });
      providerModelCount += 1;
    }

    if (providerModelCount > 0) {
      providers.push({ id: providerId, name: providerName, modelCount: providerModelCount });
    }
  }

  if (models.length === 0) return null;
  return { providers: sortProviders(providers), models };
}

function parseDiskCache(raw: unknown): LoadedIndex | null {
  if (!isRecord(raw) || raw.version !== CACHE_SCHEMA_VERSION) return null;
  const fetchedAt = trimmedString(raw.fetchedAt);
  if (!fetchedAt) return null;
  const fetchedAtMs = Date.parse(fetchedAt);
  if (!Number.isFinite(fetchedAtMs)) return null;
  if (!Array.isArray(raw.providers) || !Array.isArray(raw.models)) return null;

  const providers: ModelsDevProviderOption[] = [];
  for (const item of raw.providers) {
    if (!isRecord(item)) continue;
    const id = trimmedString(item.id);
    const name = trimmedString(item.name);
    const modelCount = typeof item.modelCount === "number" && Number.isInteger(item.modelCount) && item.modelCount >= 0
      ? item.modelCount
      : undefined;
    if (id && name && modelCount !== undefined) {
      providers.push({ id, name, modelCount });
    }
  }

  const models: ModelsDevModelSummary[] = [];
  for (const item of raw.models) {
    if (!isRecord(item)) continue;
    const providerId = trimmedString(item.providerId);
    const providerName = trimmedString(item.providerName);
    const id = trimmedString(item.id);
    const name = trimmedString(item.name);
    if (!providerId || !providerName || !id || !name) continue;
    const compact: CompactCachedModel = {
      providerId,
      providerName,
      id,
      name,
      ...(trimmedString(item.description) ? { description: trimmedString(item.description) } : {}),
      ...(trimmedString(item.family) ? { family: trimmedString(item.family) } : {}),
      reasoning: item.reasoning === true,
      ...(stringList(item.effortValues) ? { effortValues: stringList(item.effortValues) } : {}),
      ...(positiveInt(item.contextLimit) !== undefined ? { contextLimit: positiveInt(item.contextLimit) } : {}),
      ...(positiveInt(item.inputLimit) !== undefined ? { inputLimit: positiveInt(item.inputLimit) } : {}),
      ...(positiveInt(item.outputLimit) !== undefined ? { outputLimit: positiveInt(item.outputLimit) } : {}),
      ...(nonNegativeNumber(item.costInput) !== undefined ? { costInput: nonNegativeNumber(item.costInput) } : {}),
      ...(nonNegativeNumber(item.costOutput) !== undefined ? { costOutput: nonNegativeNumber(item.costOutput) } : {}),
      ...(stringList(item.modalitiesInput) ? { modalitiesInput: stringList(item.modalitiesInput) } : {}),
      ...(stringList(item.modalitiesOutput) ? { modalitiesOutput: stringList(item.modalitiesOutput) } : {}),
      ...(typeof item.toolCall === "boolean" ? { toolCall: item.toolCall } : {}),
      ...(typeof item.attachment === "boolean" ? { attachment: item.attachment } : {}),
      ...(trimmedString(item.releaseDate) ? { releaseDate: trimmedString(item.releaseDate) } : {}),
      ...(trimmedString(item.status) ? { status: trimmedString(item.status) } : {}),
    };
    models.push(hydrateModel(compact));
  }

  if (models.length === 0) return null;
  return {
    fetchedAt,
    fetchedAtMs,
    ...(trimmedString(raw.etag) ? { etag: trimmedString(raw.etag) } : {}),
    providers: sortProviders(providers),
    models,
  };
}

function toCompactList(models: readonly ModelsDevModelSummary[]): CompactCachedModel[] {
  return models.map(({ suggestedModel: _ignored, ...rest }) => rest);
}

async function readResponseTextBounded(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const parsedLength = Number.parseInt(contentLength, 10);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error("payload_too_large");
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("payload_too_large");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("payload_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function rankSearchMatches(
  models: readonly ModelsDevModelSummary[],
  query: string | undefined,
  providerFilter: string | undefined,
  limit: number,
): ModelsDevModelSummary[] {
  const normalizedProvider = providerFilter?.trim().toLowerCase() || undefined;
  const trimmedQuery = query?.trim().toLowerCase() ?? "";
  const tokens = trimmedQuery ? trimmedQuery.split(/\s+/).filter(Boolean) : [];

  const scored: { model: ModelsDevModelSummary; score: number }[] = [];

  for (const model of models) {
    if (normalizedProvider && model.providerId.toLowerCase() !== normalizedProvider) {
      continue;
    }

    const idLower = model.id.toLowerCase();
    const nameLower = model.name.toLowerCase();
    const providerLower = model.providerId.toLowerCase();
    const providerNameLower = model.providerName.toLowerCase();
    const familyLower = model.family?.toLowerCase() ?? "";
    const descLower = model.description?.toLowerCase() ?? "";

    let score = 0;
    if (tokens.length > 0) {
      const haystack = `${idLower} ${nameLower} ${providerLower} ${providerNameLower} ${familyLower} ${descLower}`;
      if (!tokens.every((token) => haystack.includes(token))) {
        continue;
      }
      if (idLower === trimmedQuery) score += 10_000;
      else if (idLower.startsWith(trimmedQuery)) score += 6_000;
      else if (nameLower === trimmedQuery) score += 5_500;
      else if (nameLower.startsWith(trimmedQuery)) score += 4_000;
      else if (idLower.includes(trimmedQuery)) score += 3_000;
      else if (nameLower.includes(trimmedQuery)) score += 2_000;
      else if (tokens.every((token) => idLower.includes(token) || nameLower.includes(token))) {
        score += 1_500;
      } else {
        score += 500;
      }
    }

    const providerRank = PRIORITY_PROVIDER_RANK.get(providerLower);
    if (providerRank !== undefined) {
      score += 1_200 - providerRank * 60;
    }

    if (model.status === "deprecated") {
      score -= 800;
    }
    if (model.effortValues && model.effortValues.length > 0) {
      score += 80;
    }

    scored.push({ model, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const dateA = a.model.releaseDate ?? "";
    const dateB = b.model.releaseDate ?? "";
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    const idCmp = a.model.id.localeCompare(b.model.id);
    if (idCmp !== 0) return idCmp;
    return a.model.providerId.localeCompare(b.model.providerId);
  });

  return scored.slice(0, limit).map((item) => item.model);
}

/**
 * Deep server-side `models.dev` catalog service:
 * fetches `https://models.dev/api.json` on demand with single-flight deduplication,
 * conditional ETag support, bounded payload reads, atomic disk caching, stale-while-error
 * fallback, and fast server-side ranked search.
 */
export function createModelsDevService(options: ModelsDevServiceOptions = {}): ModelsDevService {
  const apiUrl = options.apiUrl ?? MODELS_DEV_API_URL;
  const cachePath = options.cachePath;
  const fetchFn: ModelsDevFetchFn =
    options.fetchFn ?? ((url, init) => fetch(url, init as RequestInit));
  const now = options.now ?? (() => new Date());
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  let memoryIndex: LoadedIndex | null = null;
  let diskLoaded = false;
  let inFlight: Promise<{ index: LoadedIndex; cached: boolean; stale: boolean; warning?: Diagnostic }> | null = null;

  async function readDiskCache(): Promise<LoadedIndex | null> {
    if (!cachePath) return null;
    try {
      const text = await readFile(cachePath, "utf8");
      return parseDiskCache(JSON.parse(text));
    } catch {
      return null;
    }
  }

  async function writeDiskCache(index: LoadedIndex): Promise<void> {
    if (!cachePath) return;
    const payload: DiskCachePayload = {
      version: CACHE_SCHEMA_VERSION,
      fetchedAt: index.fetchedAt,
      ...(index.etag ? { etag: index.etag } : {}),
      providers: index.providers,
      models: toCompactList(index.models),
    };
    const tmpPath = `${cachePath}.tmp.${process.pid}.${randomUUID()}`;
    try {
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(tmpPath, JSON.stringify(payload), "utf8");
      await rename(tmpPath, cachePath);
    } catch {
      await unlink(tmpPath).catch(() => undefined);
    }
  }

  async function fetchFresh(existing: LoadedIndex | null): Promise<{
    index: LoadedIndex;
    cached: boolean;
    stale: boolean;
    warning?: Diagnostic;
  }> {
    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (existing?.etag) {
      headers["if-none-match"] = existing.etag;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    unrefTimer(timer);

    try {
      const response = await fetchFn(apiUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (response.status === 304 && existing) {
        const refreshedAt = now();
        const refreshed: LoadedIndex = {
          ...existing,
          fetchedAt: refreshedAt.toISOString(),
          fetchedAtMs: refreshedAt.getTime(),
        };
        memoryIndex = refreshed;
        await writeDiskCache(refreshed);
        return { index: refreshed, cached: true, stale: false };
      }

      if (!response.ok) {
        throw new Error(`http_${response.status}`);
      }

      const text = await readResponseTextBounded(response, maxBytes);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("invalid_payload");
      }

      const parsed = parseModelsDevCatalog(json);
      if (!parsed) {
        throw new Error("invalid_payload");
      }

      const fetchedDate = now();
      const etag = trimmedString(response.headers.get("etag"));
      const fresh: LoadedIndex = {
        fetchedAt: fetchedDate.toISOString(),
        fetchedAtMs: fetchedDate.getTime(),
        ...(etag ? { etag } : {}),
        providers: parsed.providers,
        models: parsed.models.map(hydrateModel),
      };
      memoryIndex = fresh;
      await writeDiskCache(fresh);
      return { index: fresh, cached: false, stale: false };
    } catch (error) {
      const diagnostic =
        error instanceof Error && error.message === "invalid_payload"
          ? diag("models_dev_invalid_payload")
          : diag("models_dev_fetch_failed");

      if (existing) {
        return { index: existing, cached: true, stale: true, warning: diagnostic };
      }
      throw diagnostic;
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensureIndex(forceRefresh: boolean): Promise<{
    index: LoadedIndex;
    cached: boolean;
    stale: boolean;
    warning?: Diagnostic;
  }> {
    if (!memoryIndex && !diskLoaded) {
      diskLoaded = true;
      memoryIndex = await readDiskCache();
    }

    const current = memoryIndex;
    const isFresh =
      current !== null &&
      !forceRefresh &&
      now().getTime() - current.fetchedAtMs < ttlMs;

    if (isFresh && current) {
      return { index: current, cached: true, stale: false };
    }

    if (!inFlight) {
      inFlight = fetchFresh(current).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  return {
    async search(input: ModelsDevSearchInput): Promise<ModelsDevSearchOutput> {
      const limit = Math.min(
        Math.max(input.limit ?? DEFAULT_SEARCH_LIMIT, 1),
        MAX_SEARCH_LIMIT,
      );
      try {
        const { index, cached, stale, warning } = await ensureIndex(Boolean(input.forceRefresh));
        const items = rankSearchMatches(index.models, input.query, input.provider, limit);
        return {
          ok: true,
          items,
          providers: index.providers,
          totalModels: index.models.length,
          fetchedAt: index.fetchedAt,
          cached,
          stale,
          ...(warning ? { warning } : {}),
        };
      } catch (error) {
        const diagnostic =
          isRecord(error) && typeof error.code === "string"
            ? (error as Diagnostic)
            : diag("models_dev_fetch_failed");
        return { ok: false, error: diagnostic };
      }
    },
  };
}

export function defaultModelsDevCachePath(paseoHomeDir: string): string {
  return join(paseoHomeDir, "plugin-data", "model-sync", "models-dev-cache.json");
}
