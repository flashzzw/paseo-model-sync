# paseo-model-sync

A unified model catalog control plane for Paseo daemons. It inspects every coding agent configured or available on a Paseo host and manages its model catalog using the right strategy for each agent — without ever modifying provider `command` or `env` settings.

## Two active strategies (+ inspect-only)

1. **Local file sync (`file-sync`)** — One-way synchronization from local tool settings into `providers.<id>.models` (and `additionalModels: []`). Default for:
   - **Claude Code** (`claude-settings`)
   - **Codex** (`codex`)
   - **OpenCode** (`opencode`, v1 `provider` & v2 `providers` JSON/JSONC)
   - **Pi** (`pi`, `models.json` + optional `settings.json`)
   - **Oh My Pi / OMP** (`omp`, `models.yml`/`yaml`/`json` + optional `config.yml`/`yaml`)
   - Any custom `extends` variant of the above, plus optional **Antigravity / Magpie** (`antigravity-magpie`) and generic **Paseo Models JSON** (`paseo-models-json`) when explicitly configured.
2. **Dynamic discovery refresh (`discovery-refresh`)** — Triggers Paseo's native `providers.refresh({ providers: [id] })` on demand, on optional trigger file changes (`watchPaths`), or on a staggered periodic schedule. Never writes static `models`. Default for:
   - **Antigravity** (`antigravity`, with default trigger watch paths for Magpie's `magpie-settings.json` and `adapter.json`)
   - **GitHub Copilot** (`copilot`)
   - Custom **ACP** and standalone plugin providers (such as `agy-any`)
3. **Inspect only (`inspect-only`)** — Read-only inspection of the live Paseo catalog (list or raw JSON) with no background watching or writes.

If a `discovery-refresh` provider still has legacy static `providers.<id>.models` in Paseo config (which causes Paseo to mask dynamic discovery), Model Sync automatically highlights the conflict, pauses background refresh for that provider, and offers a confirmed one-click **Clear static override & refresh** action that sets `models: []` and `additionalModels: []` without touching `command` or `env`.

Manage agents, preview or apply file syncs, add/edit/hide models with `models.dev` lookup, trigger discovery refreshes, clear static overrides, or configure background automation from **Settings → Plugins → Model Sync → Sync Settings**. The bilingual `en` / `zh-CN` UI communicates over `model-sync.status`, `model-sync.status-stream`, `model-sync.preview`, `model-sync.sync`, `model-sync.refresh`, `model-sync.clear-override`, `model-sync.apply-catalog-edits`, and `model-sync.models-dev-search`.

## Install

With plugins enabled on your Paseo daemon (`>= 0.17.3` on both daemon and client):

```sh
paseo plugin install github:flashzzw/paseo-model-sync
```

Git installation runs `npm ci --omit=dev --ignore-scripts` to install locked runtime dependencies (`@getpaseo/client`, `smol-toml`, `ws`, `yaml`). New installations start with both **Local file auto-sync** (`autoSyncMode: "off"`) and **Background discovery refresh** (`autoRefreshEnabled: false`) disabled by default.

Install Model Sync separately on each Linux, WSL, or Windows daemon whose models you want to manage. Each installation resolves that daemon's own providers, launch environment, and local files.

## File-sync replacement model

Source files are read only on the daemon host. Each enabled `file-sync` provider writes only its own target, `providers.<provider-id>.models`. For example, a custom `claude-work` provider that extends `claude` automatically inherits the `claude-settings` format and writes `providers.claude-work.models`.

An applied file sync replaces that provider's complete model list in source order. The plugin sends one config patch containing the new `models` array and `additionalModels: []`, then reads both fields back and succeeds only when `models` matches in content and order and `additionalModels` is empty.

- Model entries absent from the source are removed; entries present in the source are added or updated.
- Source order is significant: reordering models triggers a write.
- A stale `additionalModels` overlay is cleared even when `models` already matches.
- Disabling a provider leaves its Paseo catalog untouched.
- Read and parse failures preserve the existing Paseo catalog and emit structured, secret-free diagnostics.
- Manual **Preview** is always read-only; manual **Sync** always applies directly (independent of `autoSyncMode`), with a lightweight confirmation step when syncing without a recent preview or when removing/clearing models.

### Empty source lists

- Manual **Preview** stays read-only.
- Manual **Sync** writes `models: []` and `additionalModels: []`, letting Paseo fall back to provider discovery.
- Background **Auto-sync (Apply)** pauses on an empty source instead of automatically deleting the Paseo catalog.

## Dynamic discovery refresh model

- Manual **Refresh now** and **Refresh discovery** trigger `paseo.providers.refresh({ providers: [id] })` and diff the refreshed Paseo discovery snapshot against the previous snapshot.
- Background automation runs only when `autoRefreshEnabled: true` and the provider is enabled:
  - Optional `watchPaths` (missing files silently ignored; baseline-stamped so watcher reattach never triggers idle ACP subprocesses) trigger a debounced refresh when a watched file actually changes.
  - Periodic refresh (`refreshIntervalSec > 0`, `60..86400` seconds, or `0` for watch/manual only) schedules staggered refreshes with exponential backoff on transient failures.
  - Background discovery refreshes execute through an isolated concurrency-1 queue with per-provider in-flight locking so slow ACP refreshes never block `file-sync` operations.
- When `providers.<id>.models` is non-empty on a `discovery-refresh` provider, automatic background refresh pauses with `static_override_masking`, and `model-sync.clear-override` clears `models: []` + `additionalModels: []` safely.

## Source formats and provider binding

Model Sync decouples **Provider Binding** (strategy, target provider ID, refresh cadence, trigger files) from **Source Format** (how local files are discovered and parsed). See [GLOSSARY.md](./GLOSSARY.md) and [`docs/adr/`](./docs/adr/) for the architecture decisions (ADR-0001..0007).

Default strategy & binding priority for each provider:
1. Explicit user override (`providers.<id>.strategy`, plus optional `sourceFormat`/`sourcePath` for `file-sync` or `refreshIntervalSec`/`watchPaths` for `discovery-refresh`).
2. Legacy `file-sync` shorthand: specifying `sourceFormat` or `sourcePath` without `strategy` implies `file-sync`.
3. Auto-bound local file agent families (`claude`, `codex`, `opencode`, `pi`, `omp`, and their `extends` children) → `file-sync`.
4. All other providers (`antigravity`, `copilot`, `extends: "acp"`, plugin providers like `agy-any`) → `discovery-refresh` (with `antigravity-magpie` retained as fallback adapter if you switch `antigravity` to `file-sync`).

| Format ID | Agent family | Default discovery on daemon host | Accepted override extensions |
| --- | --- | --- | --- |
| `claude-settings` | **Claude Code** | `<CLAUDE_CONFIG_DIR>/settings.json` or `~/.claude/settings.json` | `.json` |
| `codex` | **Codex** | `<CODEX_HOME>` or `~/.codex` (`config.toml` + catalog / `models_cache.json`) | `.toml`, `.json` |
| `opencode` | **OpenCode** | `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, or `XDG_CONFIG_HOME/opencode/opencode.{jsonc,json}` | `.jsonc`, `.json` |
| `pi` | **Pi** | `<PI_CODING_AGENT_DIR>` or `~/.pi/agent` (`models.json` + optional `settings.json`) | `.json`, `.jsonc` |
| `omp` | **Oh My Pi** | `<PI_CODING_AGENT_DIR>` or `~/.omp/agent` (`models.{yml,yaml,json}` + optional `config.{yml,yaml}`) | `.yml`, `.yaml`, `.json` |
| `antigravity-magpie` | **Antigravity / Magpie** (fallback `file-sync`) | `~/.gemini/antigravity-cli/magpie-settings.json` | `.json` |
| `paseo-models-json` | **Paseo Models JSON** | None (explicit `sourcePath` required) | `.json` |

Every file-sync adapter fails closed when custom wrapper scripts, inline config env vars (e.g. `OPENCODE_CONFIG_CONTENT`), or explicit CLI profile/settings flags make automatic path resolution ambiguous — prompting you to pick an explicit source override file in the agent's detail modal.

## Catalog transforms & session defaults

- **Manual model additions, hiding & `models.dev` lookup**. Add or edit custom models (`customModels`) and hide or restore upstream models (`excludedModels`) on any non-disabled provider. Search the daemon-cached `https://models.dev/` catalog to fill in model IDs, labels, descriptions, and reasoning effort levels (`low`..`max`), or edit those fields manually. For ordinary providers, Model Sync writes the Paseo catalog fields `models` and `additionalModels` and detects drift from external edits.
- **Codex Direct**. Model Sync saves model edits and resolves them for Direct, which publishes to Paseo and its Codex profile. **Refresh now** asks Direct to fetch its upstream `/models`, including when a previous failure disabled the provider. Automatic probing stays with Direct; Model Sync does not start a second scheduler or use generic discovery for this provider. Ownership is identified by its stable provider ID, management marker and `extends: "codex"`, independent of the Codex provider name and executable path.
- **Codex Direct defaults and capabilities**. Choose the default model in the editor and optionally a separate review model in provider details (otherwise it follows the default). An explicitly selected reviewer must remain in the effective catalog. models.dev imports retain context/input/output limits, input/output modalities, tool/attachment flags and prices in saved model metadata, including when reopening the editor. Direct maps supported context/input-modality fields into Codex's runtime catalog; descriptive fields are not treated as gateway capability guarantees. Ordinary Paseo catalog writes and drift checks use only supported picker fields.
- **Automatic deduplication**: Claude Code deduplicates tier alias / env expansions against explicit `[1m]` picker models (preferring the `[1m]` entry while preserving `isDefault`). All `file-sync` sources also run through exact-ID deduplication and report `dedupedCount` in previews/syncs when duplicates are merged.
- **Model ordering (`file-sync`)**: Choose `source`, `label-asc`, or `custom` (`modelOrder` with pin-to-top and move up/down controls). `discovery-refresh` providers keep Paseo's native discovery order without writing static `models`.
- **Per-model default thinking effort**: Click any model's thinking chips in **Current catalog** to set `modelThinkingDefaults[modelId]`. Applied statically to `thinkingOptions[].isDefault` for `file-sync` providers, and dynamically at runtime (composer + `agent.create.before`) for `discovery-refresh` providers.
- **Per-provider new-session default permission mode**: Choose `defaultModeId` per provider from Paseo's reported `modes` (or follow Paseo's built-in default). Pre-selected in new-session composers (`draft` / `new-workspace`) and injected by the `agent.create.before` hook when unspecified by the caller; explicit user/caller choices and internal sessions are never overridden.

## Settings (Schema v6)

| Key | Default | Meaning |
| --- | --- | --- |
| `autoSyncMode` | `"off"` | Background `file-sync` watch behavior: `"off"`, `"preview"`, or `"apply"`. |
| `autoRefreshEnabled` | `false` | Master toggle for background `discovery-refresh` watchers and periodic schedules. |
| `defaultRefreshIntervalSec` | `300` | Default periodic refresh interval in seconds (`0` = watch/manual only, or `60..86400`). |
| `providers.<id>.enabled` | `true` for available active agents; `false` for unavailable or `inspect-only` | Include this provider in batch and background operations. |
| `providers.<id>.strategy` | Automatic (`file-sync` or `discovery-refresh`) | Override strategy: `"file-sync"`, `"discovery-refresh"`, or `"inspect-only"`. |
| `providers.<id>.sourceFormat` | Automatic | Bind a specific source format adapter (`file-sync`). |
| `providers.<id>.sourcePath` | Automatic | Point a `file-sync` provider to a specific local file on the daemon host. |
| `providers.<id>.refreshIntervalSec` | Follow global | Per-provider periodic refresh interval override (`0` or `60..86400`). |
| `providers.<id>.watchPaths` | Automatic (default trigger files for `antigravity`, none otherwise) | Optional absolute or `~/` trigger file paths for `discovery-refresh`. |
| `providers.<id>.modelSortMode` | `"source"` | Model list ordering for `file-sync`: `"source"`, `"label-asc"`, or `"custom"`. |
| `providers.<id>.modelOrder` | Unset | Ordered model IDs for `modelSortMode: "custom"` (unlisted/new models append in source order). |
| `providers.<id>.modelThinkingDefaults` | Unset | Map of `modelId -> thinkingOptionId` overriding per-model default thinking effort. |
| `providers.<id>.defaultModeId` | Unset (follow Paseo default) | Default permission mode ID pre-selected for new sessions on this provider. |
| `providers.codex-direct.reviewModelId` | Unset (follow selected model) | Optional separate review model for Codex Direct. |
| `providers.<id>.customModels[].metadata` | Unset | Imported capability and price data retained in plugin settings; passed to Direct through its catalog resolver. |

Settings v1–v5 migrate losslessly to v6:
- v1–v3 `autoSync` + `dryRun` and legacy top-level provider booleans migrate identically.
- v4 providers with explicit `sourceFormat` or `sourcePath` preserve `strategy: "file-sync"`.
- Unoverridden `antigravity` transitions cleanly to `discovery-refresh` and immediately detects any legacy static `models` override for one-click cleanup.
- v5 settings migrate directly to v6 while normalizing optional `modelOrder` and `modelThinkingDefaults` entries.

### RPC & subscription contracts

| Contract | Kind | Behavior |
| --- | --- | --- |
| `model-sync.status` | RPC | Returns version, host platform, `autoSyncMode`, `autoRefreshEnabled`, `defaultRefreshIntervalSec`, monotonic `catalogVersion`, `settingsError`, `discoveryError`, registered `formats`, per-provider strategy/binding/static-override/runtime status, and cached `lastResults`. |
| `model-sync.status-stream` | Subscription | Streams live `StatusSnapshot` updates whenever settings, watchers, sync/refresh results, or `catalogVersion` change. |
| `model-sync.preview` | RPC | Read-only diff for one `file-sync` provider or all enabled `file-sync` providers. |
| `model-sync.sync` | RPC | Applies the full-replacement catalog patch for one `file-sync` provider or all enabled `file-sync` providers. |
| `model-sync.refresh` | RPC | Triggers `paseo.providers.refresh` for one `discovery-refresh` provider or all enabled `discovery-refresh` providers and returns snapshot diffs. |
| `model-sync.refresh` with `provider: "codex-direct"` | RPC | Calls `codex-direct.catalog-refresh-v1`, then diffs the catalog published by Direct. Works while Direct is unavailable. |
| `model-sync.resolve-codex-direct-catalog-v2` | RPC | Applies saved model rules and returns capability metadata and optional `reviewModelId`. The v1 resolver remains available for older Direct installations. |
| `model-sync.clear-override` | RPC | Clears `models: []` and `additionalModels: []` for a provider (without touching `command` or `env`), verifies read-back, and optionally refreshes dynamic discovery. |

## Privacy and security

- Reads local tool configuration strictly on the daemon host. Never opens credential files (`auth.json`, `.env`, `local-credential`, etc.) and ignores API keys or tokens inside multi-purpose config files.
- Never modifies `command` or `env` on any Paseo provider.
- Structured diagnostics (`{ code, params }`) cross the server ↔ client boundary without raw file contents, secrets, or parser excerpts.
- models.dev lookup fetches its public catalog on the daemon host, then searches the local cache. Direct refresh delegates the upstream request and authentication to Direct; Model Sync does not receive the upstream key.
- Background automation connects only to the local daemon for the same Paseo home using verified local transports (loopback TCP, Unix socket, or Windows named pipe).

For paired upgrades, update Model Sync before Codex Direct. Both plugins need the new contracts for manual upstream refresh, imported capabilities and separate review-model selection.

## Project structure

```text
GLOSSARY.md                 # Domain terminology
docs/adr/                   # Architecture Decision Records (ADR-0001..0006)
shared/                     # Schemas, catalog transform pipeline, snapshot normalization, settings v6, diagnostics, RPC contracts
server/
  sources/                  # Deep Source Registry + 7 SourceFormatAdapter modules
  coordinator.ts            # Deep Sync Coordinator (file-sync queue, isolated discovery-refresh queue, incremental watchers, live push)
  session-defaults.ts       # agent.create.before hook for per-provider modeId and per-model thinkingOptionId defaults
  file-monitor.ts           # Parent-directory watcher and periodic consistency check
  connection.ts             # Verified local Paseo daemon connection
  diff.ts                   # Ordered model diff computation
  errors.ts                 # Secret-free ModelSyncError & structured diagnostic helpers
client/
  composer-defaults.tsx     # Headless composer item applying draft/new-workspace session defaults
  workspace-state.ts        # Pure in-process 4-group roster, confirmation, and validation projections
  catalog.ts                # Paseo config + snapshot catalog parsing (overlay deduplication)
  diagnostics.ts            # Bilingual structured diagnostic & format label rendering
  messages.ts               # Bilingual en / zh-CN message catalog
  use-model-sync.ts         # Thin React controller hook (subscription + RPC)
  settings.tsx              # Settings screen, static override banner & confirmation modal
  components/               # ProviderRoster, ProviderDetailModal, ModelList, UI primitives
index.server.ts             # Thin Paseo server plugin entry (settings, coordinator, agent.create.before hook, RPCs)
index.client.tsx            # Paseo client plugin entry (settings screen + headless composer defaults)
```

## Development & release

```sh
npm install
npm run release:check
```

Load locally. Paseo plugins run as trusted, unsandboxed code:

```sh
paseo plugin install /abs/path/to/paseo-model-sync
paseo plugin reload model-sync
paseo plugin logs model-sync
```

### Release workflow (single `main` + SemVer tag)

1. Update the version consistently in `package.json`, `server/coordinator.ts` (`PLUGIN_VERSION`), and `package-lock.json` (`npm install --package-lock-only --ignore-scripts`).
2. Run `npm run release:check` (typecheck, full test suite, lockfile/version alignment, `OVERVIEW.md` listing validation, and runtime boundary checks).
3. Commit and push to `main`, then push an annotated tag:

```sh
git tag -a v0.6.0 -m "v0.6.0"
git push origin main v0.6.0
```

Pushing a `v*.*.*` tag automatically runs CI checks and creates the GitHub Release via `.github/workflows/release.yml`. Then submit the update to [`getpaseo/plugins`](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml) referencing the tag (e.g. `v0.6.0`).
