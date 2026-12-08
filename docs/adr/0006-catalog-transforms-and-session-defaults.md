# ADR-0006: Catalog Transform Pipeline and Dual-Layer Runtime Session Defaults

- **Date**: 2026-12-08
- **Status**: Accepted

## Context

Users managing multiple Paseo providers through Model Sync needed four capabilities on top of the dual-track architecture established in ADR-0005:

1. **Model list deduplication**: In Claude Code configurations where a user explicitly defines a `[1m]` model entry in `modelPicker.options` (or top-level `model`) while a tier alias (`opus`, `sonnet`, `haiku`, `fable`) or env variable expands to the same base model without `[1m]`, duplicate models appeared (e.g. `anyrouter/gemini-4-neon-cc-format[1m]` alongside `anyrouter/gemini-4-neon-cc-format` with `(Opus)`). Generic sources could also emit duplicate IDs.
2. **Model list ordering**: Users want to reorder models (`source`, `label-asc`, or `custom` pin/move order) for `file-sync` catalogs without editing local tool config files.
3. **Per-model default thinking effort**: Users want to override the default thinking effort (`low`, `medium`, `high`, `xhigh`, `max`, etc.) per model across both `file-sync` and `discovery-refresh` providers.
4. **Per-provider new-session default permission mode**: Users want each provider to start new sessions in a chosen permission mode (e.g., `plan`, `default`, `bypassPermissions`, `full-access`) without changing Paseo's built-in defaults for other providers or overriding explicit caller/user selections.

## Decision

1. **Explicit `[1m]` preference in Claude deduplication + generic Catalog Transform Pipeline (`shared/catalog-transform.ts`)**:
   - In `server/sources/claude.ts`, track explicit non-tier `[1m]` models by stripped base ID. When a tier alias or env variable expands to the same base ID without `[1m]`, map its deduplication key to the explicit `[1m]` entry and preserve `[1m]` over non-`[1m]` expansions regardless of order while merging `isDefault`. Also always deduplicate by routed model ID regardless of `replaceBuiltInOptions`.
   - Introduce a shared pure pipeline `transformCatalogModels`: `deduplicateCatalogModels` → `sortCatalogModels` → `applyThinkingDefaults`, executed by `SyncCoordinator` on every `file-sync` preview/sync/auto-check and reused by the client UI for live preview.
2. **Preserve ADR-0005 for `discovery-refresh` ordering**:
   - Custom ordering (`modelSortMode` / `modelOrder`) applies only to `file-sync` providers (where Paseo reads the static `providers.<id>.models` array order).
   - `discovery-refresh` providers keep Paseo's native dynamic discovery order and never receive static `models` writes.
3. **Dual-layer runtime Session Defaults (`client/composer-defaults.tsx` + `server/session-defaults.ts`)**:
   - **Client layer**: Register a headless composer item (`addComposerItem`) that pre-selects `defaultModeId` and per-model `modelThinkingDefaults` in `"draft"` and `"new-workspace"` composers when initialized or when switching provider/model. It tracks applied keys in refs so manual user edits in the composer are never overwritten, and never runs on `"agent"` (already-running) composers.
   - **Server layer**: Register `server.addHook("agent.create.before", ...)` as a fail-open safety net for CLI/API/non-composer session creation. It injects `modeId` / `thinkingOptionId` only when omitted by the caller (`=== undefined`), skips `config.internal === true`, and validates every value against live `paseo.providers.snapshot()` capabilities (`modes` and `models[].thinkingOptions`).
   - For `file-sync` providers, `modelThinkingDefaults` is additionally baked into `thinkingOptions[].isDefault` during sync; for `discovery-refresh` providers, it takes effect purely at runtime without writing static config.
4. **Settings Schema v6 with strategy-isolated watcher keys**:
   - Extend per-provider preferences with `modelSortMode`, `modelOrder`, `modelThinkingDefaults`, and `defaultModeId` (lossless v5 → v6 migration).
   - Include `modelSortMode`, `modelOrder`, and `modelThinkingDefaults` in `file-sync` `providerPreferenceKey` so background auto-sync reacts to them, while excluding `defaultModeId` from all watcher keys and excluding `modelThinkingDefaults` from `discovery-refresh` keys so changing runtime defaults never restarts watchers or timers.

## Consequences

- Zero changes to `requirements.paseo` (`>=0.17.3` already provides `providers.snapshot()` with `modes` and `defaultModeId`, `addHook("agent.create.before")`, and `addComposerItem`).
- ADR-0005 guarantees remain intact: `discovery-refresh` providers never get static `models` overrides, and provider `command` / `env` are never touched.
- Both desktop/web/mobile composer UX and headless CLI/API agent creation honor configured session defaults without fighting explicit user overrides.
