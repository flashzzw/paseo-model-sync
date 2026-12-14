# Model Sync

Unified model catalog control plane for Paseo providers on the daemon host, supporting both one-way local configuration synchronization and dynamic/ACP discovery refresh without modifying provider launch commands or secrets.

## Language

**Provider**:
An agent entry configured or available on the local Paseo daemon, whether built-in, derived via `extends`, ACP-based, or plugin-registered.
_Avoid_: Kind, agent kind, sync target

**Catalog Strategy**:
The per-**Provider** control policy: `file-sync` (parse local files and write `providers.<id>.models`), `discovery-refresh` (trigger Paseo dynamic model discovery via `providers.refresh`), or `inspect-only` (read-only catalog inspection).
_Avoid_: Sync mode, refresh mode, strategy type

**Source Format**:
A self-contained definition of how to locate, watch, and parse a particular local configuration format into a **Model Catalog**, decoupled from any single **Provider** ID.
_Avoid_: Source kind, tool type, parser kind

**Provider Binding**:
The resolved association between a Paseo **Provider**, its **Catalog Strategy**, its optional **Source Format** (for `file-sync`) or **Trigger Watch Paths** and cadence (for `discovery-refresh`), and any detected **Static Override Conflict**.
_Avoid_: Runtime provider, target record

**Model Catalog**:
An ordered collection of models—along with each model's display metadata, default flag, and thinking options—produced by a **Source Format** or held by Paseo for a **Provider**.
_Avoid_: Model list, cache, preset list

**Source Override**:
A per-**Provider** configuration specifying an explicit source file path and/or **Source Format** that takes precedence over automatic source discovery.
_Avoid_: Custom path, manual source

**Discovery Refresh**:
An on-demand, file-triggered, or scheduled invocation of Paseo's `providers.refresh({ providers: [id] })` that refreshes Paseo's dynamic model discovery cache for a `discovery-refresh` **Provider** without writing static `providers.<id>.models`.
_Avoid_: Polling sync, ACP sync

**Trigger Watch Path**:
An optional local file path monitored for a `discovery-refresh` **Provider** (for example, Magpie settings for `antigravity`) whose modification triggers a debounced **Discovery Refresh** rather than being parsed into static config.
_Avoid_: Source path (for discovery providers)

**Static Override Conflict**:
The condition where a `discovery-refresh` **Provider** still has a non-empty `providers.<id>.models` array in Paseo config, which causes Paseo to mask dynamic discovery until the static override is cleared (`models: [], additionalModels: []`).
_Avoid_: Config clash, stale sync

**Source Registry**:
The catalog of available **Source Format** definitions and strategy resolution rules that resolves each discovered Paseo **Provider** into a **Provider Binding** and publishes each format's declarative metadata.
_Avoid_: Runtime loader, provider manager, source factory

**Auto-Sync Mode**:
The host-level background policy (`off`, `preview`, or `apply`) that governs whether local source file changes for `file-sync` providers trigger no action, automatic preview, or automatic Paseo catalog writes, independent of manual actions.
_Avoid_: Dry-run mode, sync mode

**Sync Coordinator**:
The single server-side coordinator owning **Provider** discovery, source file monitoring, serialized file-sync execution, independent discovery-refresh scheduling and concurrency control, static override cleanup, and live runtime status updates.
_Avoid_: Sync engine, auto-sync service, background worker

**Catalog Transform**:
The shared pure pipeline (`applyManualCatalogEdits` → `deduplicateCatalogModels` → `sortCatalogModels` → `applyThinkingDefaults`) applied before diffing and writing to Paseo, and reused by the settings UI for live preview.
_Avoid_: Post-processor, model mapper

**Manual Catalog Edits**:
Per-**Provider** persistent rules (`customModels` and `excludedModels`) that add/override custom models or hide existing catalog models across all non-disabled providers, applied via `file-sync` or on-demand `model-sync.apply-catalog-edits`, with live **Manual Catalog Drift** detection when external writers alter Paseo's catalog.
_Avoid_: Manual overrides, blacklist

**`models.dev` Catalog Cache**:
The daemon-host cached index of `https://models.dev/api.json` queried on demand via `model-sync.models-dev-search` to auto-fill `PaseoModel` metadata (ID, display name, description, reasoning effort `thinkingOptions`) without transferring the full upstream payload to clients.
_Avoid_: Remote model registry

**Session Defaults**:
Per-**Provider** runtime defaults (`defaultModeId` for new sessions and per-model `modelThinkingDefaults`) pre-selected in draft/new-workspace composers and enforced via the server `agent.create.before` hook when unspecified by the caller, without overriding explicit choices or writing static `models` on `discovery-refresh` providers.
_Avoid_: Forced mode, global override
