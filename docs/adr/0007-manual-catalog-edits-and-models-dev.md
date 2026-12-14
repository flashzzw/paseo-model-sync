# ADR-0007: Manual Catalog Edits and Server-Cached `models.dev` Lookup

- **Date**: 2026-12-14
- **Status**: Accepted

## Context

Some Paseo providers rely on upstream endpoints or third-party plugins (for example, `codex-direct` extending `codex` with custom CLI arguments) whose model discovery path omits newly released or preview models (such as `gpt-6.3-astra`), or includes noisy/unwanted entries that users want hidden.

Users need a safe, first-class way to:
1. Manually add or edit models on **any** non-disabled Paseo provider — whether `file-sync` (with or without a resolvable local source), `discovery-refresh`, or `inspect-only`.
2. Delete manually added custom models directly, while hiding upstream/existing catalog models in a persistent exclusion list so future syncs do not resurrect them (and allowing one-click restore).
3. Auto-fill model parameters (`id`, `label`, `description`, `thinkingOptions` from reasoning effort levels) from `https://models.dev/api.json` without transferring the full ~6.8 MB catalog to clients or breaking offline usage.
4. Keep strict write boundaries: writes touch only `providers.<id>.models` (and `additionalModels: []`), never modifying local CLI configs (`~/.codex/`, etc.) or provider `command`/`env`.

## Decision

1. **Settings Schema v7 (`shared/settings.ts`)**:
   - Add per-provider `customModels?: PaseoModel[]` and `excludedModels?: PaseoModel[]` (storing the full `PaseoModel` for excluded items so non-file-sync providers can display rich labels and restore hidden models immediately without requiring an upstream re-fetch).
   - Enforce mutual exclusivity during migration/normalization (`customModels` takes precedence over `excludedModels`).
   - Include `customModels` and excluded model IDs in `file-sync` `providerPreferenceKey` so background auto-sync reacts to manual edits, while keeping `discovery-refresh` watcher keys isolated.
2. **Extended Catalog Transform Pipeline & Drift Detection (`shared/catalog-transform.ts`)**:
   - Prepend `applyManualCatalogEdits(rawModels, customModels, excludedModelIds)` ahead of `deduplicateCatalogModels → sortCatalogModels → applyThinkingDefaults`.
   - Add `evaluateManualCatalogDrift(effectiveModels, customModels, excludedModels, modelThinkingDefaults)` so providers whose catalogs can be overwritten by external plugins (e.g., `codex-direct`) surface a clear drift badge and a one-click **Re-apply rules** banner.
3. **Server-Side `models.dev` Cache & Ranked Search (`server/models-dev.ts`, `shared/models-dev.ts`, `model-sync.models-dev-search` RPC)**:
   - Fetch `https://models.dev/api.json` lazily on the daemon host with single-flight deduplication, a 15-second abort timeout, a 20 MiB response cap, `If-None-Match` ETag / `304 Not Modified` revalidation, and atomic temp-file + `rename` persistence at `<paseoHome>/plugin-data/model-sync/models-dev-cache.json` (24-hour TTL).
   - Fall back to stale cached data with a structured warning if refresh fails; return structured diagnostics (`models_dev_fetch_failed`, `models_dev_invalid_payload`) on cold failure while keeping manual entry fully usable.
   - Perform ranked search and provider filtering on the server so only compact top-N results cross Paseo RPC.
4. **Unified Manual Apply RPC (`model-sync.apply-catalog-edits` in `server/coordinator.ts`)**:
   - Runs inside the coordinator's serialized queue.
   - When the provider is an enabled `file-sync` provider with a resolvable, readable local source file, reads the local source and applies the full transform pipeline; otherwise (unresolved source like `codex-direct`, missing local file, `discovery-refresh`, or `inspect-only`), operates on Paseo's live catalog (`models` + `additionalModels` or snapshot fallback) with optional `removeModelIds` (for deleting a custom model) and `restoreModels` (for instant restore).
   - Writes strictly `models` and `additionalModels: []` with read-back verification.
   - On `discovery-refresh` providers, the editor explicitly warns that applying manual edits writes a static `models` override (which can later be cleared via **Clear static override & refresh**).

## Consequences

- Users can add `gpt-6.3-astra` (or any model from `models.dev` or custom parameters) to `codex-direct` or any other provider in seconds, with reasoning effort options (`low`, `medium`, `high`, `xhigh`, `max`, etc.) auto-populated.
- If an external plugin overwrites `providers.<id>.models`, Model Sync detects the drift and restores saved additions/exclusions in one click without conflicting background write loops.
- Client bundle stays lightweight and React Native–safe (inline editor panel inside the provider detail modal, no nested `<Modal>`, no DOM APIs, no direct client network calls).
