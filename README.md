# paseo-model-sync

A Paseo plugin that performs one-way synchronization from local **Claude Code**, **Codex**, and
**Antigravity/Magpie** configuration into Paseo's model catalogs.

Manage providers, preview the resulting model list, sync manually, or enable daemon-side auto-sync from
**Settings → Plugins → Model Sync → Sync Settings**. The bilingual `en` / `zh-CN` interface uses
the `model-sync.status`, `model-sync.preview`, and `model-sync.sync` RPCs.

## Install

With plugins enabled on your Paseo daemon (`>= 0.17.3` on both daemon and client):

```sh
paseo plugin install github:flashzzw/paseo-model-sync
```

Git installation runs `npm ci --omit=dev --ignore-scripts` to install locked runtime dependencies.
New installations start with **Auto sync** off and **Sync mode** set to **Preview only**
(`dryRun: true`).

## Replacement model

Source files are read only on the daemon host and are never edited. Each enabled provider has a
fixed Paseo target, `providers.<provider>.models`.

An applied sync replaces that provider's complete model list in source order. The plugin sends one
config patch containing the new `models` array and `additionalModels: []`, then reads both fields
back. The write succeeds only when `models` matches the source in content and order and the
`additionalModels` overlay is empty.

- Model entries absent from the source are removed, and entries present in the source are added or
  updated.
- Source order is significant. Reordering models without changing their values still triggers a
  write.
- A stale `additionalModels` overlay is cleared even when `models` already matches.
- Disabling a provider leaves that provider's current Paseo configuration untouched.
- Read and parse failures leave the previous Paseo catalog intact. Write failures and read-back
  mismatches are reported as redacted errors.
- A provider-level failure is reported in its result without stopping work for the other enabled
  providers.

### Empty source lists

An empty local source list is handled explicitly:

- Manual preview stays read only.
- Manual sync in **Apply changes** mode writes `models: []` and `additionalModels: []`.
- Paseo interprets the empty effective `models` list as no fixed profile catalog and falls back to
  that provider's discovery result. The effective picker may therefore contain
  provider-discovered models, and the empty overlay adds no entries.
- Auto sync pauses for an empty source and waits for a later non-empty source or a manual sync.

## Provider sources

| Provider | Local source on the daemon host | Paseo target |
| --- | --- | --- |
| **Claude Code** | `<CLAUDE_CONFIG_DIR>/settings.json`, or `~/.claude/settings.json` when the variable is unset or empty | `providers.claude.models` |
| **Codex** | `config.toml` and its effective catalog under `CODEX_HOME`, or under `~/.codex` when the variable is unset | `providers.codex.models` |
| **Antigravity/Magpie** | `~/.gemini/antigravity-cli/magpie-settings.json` | `providers.antigravity.models` |

### Claude Code

- Reads only `settings.json`. Claude Code's local settings files and model values inherited from
  the process launch environment are outside this source.
- In normal picker mode, collects models in this order: `modelPicker.options`, top-level `model`,
  then the string environment fields `ANTHROPIC_MODEL`,
  `ANTHROPIC_SMALL_FAST_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`,
  `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, and
  `ANTHROPIC_DEFAULT_HAIKU_MODEL`.
- Trims IDs, skips blank IDs, and keeps the first occurrence of each ID. Only the trimmed top-level
  `model` sets `isDefault`.
- Preserves picker descriptions and non-blank labels. An entry with a missing or blank picker
  label uses its ID as the label, and non-picker entries have no description.
- When `modelPicker.replaceBuiltInOptions` is `true`, uses the picker options and the configured
  default. If the top-level `model` is absent from the picker but matches an
  `ANTHROPIC_DEFAULT_<TIER>_MODEL` route, the first matching tier supplies its picker position,
  label, and description. The configured model ID is preserved, including any `[1m]` suffix.
  Entries with an identical routed model ID share one row at the first matching position. The
  configured default takes precedence, followed by picker order. Context and effort suffixes
  are part of the route.
- When a tier selector's `ANTHROPIC_DEFAULT_<TIER>_MODEL` routes it to another model, the entry's
  description gains `→ <routed model>`. Tiers that share one picker label stay distinguishable.
- Applies `CLAUDE_CODE_MODEL_CAPABILITIES` in order, including exact selectors, trailing `*`
  prefix selectors, global segments, and `-cap` disabling. The `[1m]` suffix is ignored for
  capability matching. `effort` enables `low`, `medium`, and `high`, with `xhigh_effort` and
  `max_effort` adding their levels. A supported `effortLevel` selects the default effort,
  otherwise `high` is used.

### Codex

- Parses the normal `config.toml` and supports top-level `model`, `model_reasoning_effort`, and
  `model_catalog_json`.
- A valid `model_catalog_json` selects the effective catalog. Relative paths resolve from the
  config file's directory, and `~/` paths resolve from the daemon user's home. If the selected
  catalog is missing or invalid, Codex source reading fails and does not fall back.
- With no configured catalog, reads `models_cache.json`.
- Includes models whose `visibility` is `list` or absent. Preserves IDs, display names,
  descriptions, reasoning levels, and their order. A selected `model` and supported
  `model_reasoning_effort` set the model and reasoning defaults.
- A missing or blank display name uses the model ID as the label.
- Named `<profile>.config.toml` files selected through an explicit Codex `--profile` are outside
  this source.

### Antigravity/Magpie

- Reads `customModelsConfig.customModels` rows whose aliases are `magpie/<modelName>` or
  `magpie/<modelName>:<level>`. The alias must agree with the row's `modelName` and
  `thinkingLevel`.
- Publishes each model to Paseo under its bare `modelName` ID. A base `magpie/<modelName>` row is
  required, and preset rows become thinking options in addition to `default`.
- Standard thinking levels are ordered as `low`, `medium`, `high`, `xhigh`, and `max` when
  present. Other configured levels follow in source order.
- A top-level `model` that names a Magpie alias selects the corresponding Paseo model and
  thinking preset.
- The Antigravity ACP launcher must declare and accept the same bare model IDs that this plugin
  publishes to Paseo. The plugin does not inspect or validate the launcher.
- If a launcher supplies `AGY_LLM_GATEWAY_MODELS`, derive it from base rows at each launch
  instead of keeping a fixed CSV. Put the configured Magpie model first when the launcher uses
  the first CSV entry as its initial model. The launcher must also expose the configured thinking
  presets through ACP.

## Settings

Settings schema version 2 contains three provider toggles plus the sync controls.

| Key | Default | Meaning |
| --- | --- | --- |
| `claude` | `true` | Include Claude Code in status, preview, sync, and auto-sync operations. |
| `codex` | `true` | Include Codex in status, preview, sync, and auto-sync operations. |
| `antigravity` | `true` | Include Antigravity/Magpie in status, preview, sync, and auto-sync operations. |
| `dryRun` | `true` | **Preview only** mode. Operations compute diffs without writing Paseo config. |
| `autoSync` | `false` | Watch enabled providers' source files in the background. |

Version 1 preferences migrate to version 2 by preserving the provider toggles, `dryRun`, and
`autoSync`. The obsolete per-provider target choices are discarded, and `antigravity` defaults to
enabled. On the next applied sync, any legacy `additionalModels` overlay is cleared.

Open **Settings → Plugins → Model Sync → Sync Settings** for the provider cards, the full model
list each provider will have in Paseo after a sync (with added, changed, and removed entries
tagged), source paths, preview and sync actions, auto-sync controls, and recovery actions for
invalid saved settings.

### RPC contracts

| RPC | Input | Behavior |
| --- | --- | --- |
| `model-sync.status` | `{}` | Returns the plugin version, saved settings or `settingsError`, and runtime status for all three providers. |
| `model-sync.preview` | `{ provider?: "claude" \| "codex" \| "antigravity" }` | Computes a read-only preview for one provider or all enabled providers. Each result carries `models`: the complete ordered catalog Paseo will hold after the sync, each entry tagged `added`, `changed`, `unchanged`, or `removed`, followed by the removed entries. |
| `model-sync.sync` | `{ provider?: "claude" \| "codex" \| "antigravity" }` | Applies the preview when saved `dryRun` is `false`. Each result includes `written`. |

## Automatic synchronization

- Enabling **Auto sync** watches enabled providers' source files in the daemon even when the
  settings page is closed. Saved preferences survive plugin reloads and daemon restarts.
- Source read failures keep the current Paseo catalog and retry after 1 second, 3 seconds, and 10
  seconds.
- An empty source pauses automatic application and does not delete the Paseo catalog.
- Parent-directory watchers detect atomic replacements. Events are debounced for 1 second and
  followed by a 250 millisecond stability check.
- A 30 second consistency check reattaches watchers and catches missed events or newly created
  directories.
- Preview, manual sync, and auto-sync share one sequential queue. Settings and source stability
  are checked again at the write boundary.

## Privacy and security

- Reads local tool configuration only on the daemon host. It never opens tool credential files
  such as `~/.codex/auth.json`.
- Uses only the selected model fields from Claude settings. Credential-like environment values are
  ignored, and file contents or raw parser excerpts are omitted from RPC outputs, logs, and UI
  errors.
- Sends nothing to external services.
- Background sync connects only to the local daemon for the same Paseo home. It uses
  `paseo.pid` and `local-credential`, verifies the daemon identity, and accepts only local listener
  addresses.

## Project structure

```text
shared/                     # Schemas, model types, diff contracts and RPC definitions
server/
  sources/                  # Read-only Claude, Codex and Antigravity parsers
  engine.ts                 # Serialized preview and full-replacement sync engine
  auto-sync.ts              # Background watcher and retry state
  file-monitor.ts           # Parent-directory watcher and periodic recheck
  connection.ts             # Verified local Paseo daemon connection
  current.ts                # Current Paseo model and overlay reader
  diff.ts                   # Ordered model diff computation
  errors.ts                 # Redacted error and safe JSON helpers
  runtime.ts                # Path resolution, plugin status and dependencies
client/
  messages.ts               # Bilingual translations
  format.ts                 # Diff, timestamp and toast formatting
  use-model-sync.ts         # Settings and operation controller
  settings.tsx              # Main settings screen
  components/               # Provider cards, result cards and UI primitives
index.server.ts             # Paseo server plugin entry
index.client.tsx            # Paseo client plugin entry
```

## Development

```sh
npm install
npm run typecheck
npm test
```

Load locally. Paseo plugins run as trusted, unsandboxed code:

```sh
paseo plugin install /abs/path/to/paseo-model-sync
paseo plugin reload model-sync
paseo plugin logs model-sync
```
