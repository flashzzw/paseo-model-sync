---
status: accepted
---

# Dual-Track Model Catalog Control (`file-sync` vs `discovery-refresh`)

## Context

Paseo providers discover models in two fundamentally different ways:

1. **Local-config CLI agents** (`claude`, `codex`, `opencode`, `pi`, `omp`, plus custom `extends` profiles) keep their model lists in local user configuration files and benefit from writing `providers.<id>.models` into Paseo config.
2. **Dynamic / ACP / plugin providers** (`antigravity`, `copilot`, custom ACP providers, and standalone plugin providers such as `agy-any`) query upstream or local ACP adapters dynamically, and Paseo defaults ACP providers to `catalogRefresh: "on_demand"`. Writing static `providers.<id>.models` onto such providers causes Paseo (`hasReplacementModels`) to completely mask dynamic discovery—breaking model capabilities and forcing external adapter plugins (such as `paseo-agy-magpie`) to duplicate background refresh timers.

Additionally, plugin ownership boundaries require strict separation:
- Standalone agent plugins (`paseo-agy-any`) register their own provider and never touch `~/.paseo/config.json`.
- Protocol adapter plugins (`paseo-agy-magpie`) own `providers.antigravity.command` and adapter runtime without owning model catalog refresh scheduling.
- `paseo-model-sync` owns the model catalog control plane for all Paseo providers and **never modifies `command` or `env`**.

## Decision

1. **Introduce three per-provider `CatalogStrategy` modes** in Settings Schema v5:
   - `file-sync`: read local source files via a `SourceFormatAdapter`, diff, and write `providers.<id>.models` + `additionalModels: []`.
   - `discovery-refresh`: invoke `paseo.providers.refresh({ providers: [id] })` on demand, on optional `watchPaths` changes (debounced + baseline-stamped), or on a staggered periodic schedule (when `autoRefreshEnabled: true` and `refreshIntervalSec > 0`). Never writes static `models`.
   - `inspect-only`: read-only catalog inspection with no background watching or writes.

2. **Default strategy selection**:
   - Auto-bound local file families (`claude`, `codex`, `opencode`, `pi`, `omp`, and their `extends` children) default to `file-sync`.
   - `antigravity`, `copilot`, `extends: "acp"`, and any other non-auto-bound providers default to `discovery-refresh`.
   - `antigravity` keeps `antigravity-magpie` as a fallback `file-sync` adapter when the user explicitly selects `file-sync` (or migrates from v1–v4 with an explicit `sourceFormat`/`sourcePath`), and uses Magpie's `magpie-settings.json` + `<paseoHome>/plugin-data/agy-magpie/adapter.json` as default `watchPaths` in `discovery-refresh` mode.

3. **Detect and resolve Static Override Conflicts**:
   - Whenever a `discovery-refresh` provider still has non-empty `providers.<id>.models`, Model Sync flags `staticOverrideMasking: true`, pauses automatic background refreshes for that provider, and exposes `model-sync.clear-override` (explicitly confirmed in the UI) to patch `{ models: [], additionalModels: [] }` without touching `command` or `env` and immediately re-run discovery.

4. **Isolate discovery refresh concurrency from file-sync**:
   - Background `discovery-refresh` jobs run through a dedicated concurrency-1 queue with per-provider in-flight locks, staggered startup offsets, exponential backoff, and baseline `sourceStamp` checks on watcher reattach—so slow ACP discovery never blocks `file-sync` previews/syncs and idle trigger files never spawn subprocesses.

## Consequences

- `paseo-model-sync` becomes the single control plane for both static file-synced catalogs and dynamic ACP catalogs while preserving full compatibility with Paseo `>= 0.17.3`.
- Existing v1–v4 settings migrate losslessly to v5: explicit `sourceFormat`/`sourcePath` overrides stay on `file-sync`, while unoverridden `antigravity` transitions cleanly to `discovery-refresh` and immediately surfaces any legacy static `models` via the conflict banner for one-click cleanup.
- Protocol adapter plugins like `paseo-agy-magpie` can drop duplicate catalog polling timers once users adopt `paseo-model-sync` v0.5.0+.
