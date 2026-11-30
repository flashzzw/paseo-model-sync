# paseo-model-sync

A Paseo plugin that performs one-way synchronization from your local **Claude Code** and **Codex**
configuration into Paseo's provider model catalogs.

Manage providers, preview diffs, sync manually, or enable daemon-side auto-sync from
**Settings → Plugins → Model Sync → Sync Settings** (bilingual `en` / `zh-CN` UI) or via the
`model-sync.status`, `model-sync.preview`, and `model-sync.sync` RPCs.

## Install

With plugins enabled on your Paseo daemon (`>= 0.17.3` on both daemon and client):

```sh
paseo plugin install github:flashzzw/paseo-model-sync
```

Git installation runs `npm ci --omit=dev --ignore-scripts` to install locked runtime dependencies.
New installations start with **Auto sync** off and **Sync mode** set to **Preview only** (`dryRun: true`).

## Sync Direction

Strictly one way: **local tool config → Paseo**. Source files are read only on the daemon host and
are never edited.

| Provider | Local source (read only) | Default Paseo target |
| --- | --- | --- |
| **Claude Code** | `<CLAUDE_CONFIG_DIR>/settings.json` (fallback: `~/.claude/settings.json`) | `agents.providers.claude.additionalModels` |
| **Codex** | `~/.codex/models_cache.json` (`models[]`) + optional `~/.codex/config.toml` (`model`) | `agents.providers.codex.models` |

The daemon config API exposes these targets as `providers.<provider>.<target>`.

### Privacy & Security

- Never opens tool credential files (such as `~/.codex/auth.json`).
- Ignores credential fields in Claude settings (such as `env.ANTHROPIC_AUTH_TOKEN`); no config values, credentials, or raw JSON/SDK parser errors are included in RPC outputs, logs, or UI errors.
- Sends nothing to external services.
- For background operation, authenticates to the local daemon using the same Paseo home's `paseo.pid` and `local-credential`, verifying daemon identity before accessing config.

## Settings UI

Open **Settings → Plugins → Model Sync → Sync Settings**:

- **Sync Overview**: Shows overall running state, **Auto sync** toggle, **Sync mode** (`Preview only` / `Apply changes`), quick actions (`Preview all` / `Sync now`), and manual refresh.
- **Operation Results**: Dismissible per-provider cards showing outcome badges, structured diff chips (`+added`, `~updated`, `-removed`, `kept`, `unchanged`), and expandable model-level diffs with localized field names.
- **Providers**: Unified cards for Claude Code and Codex with enable toggles, target metadata, phase badges, session timestamps, inline alerts, structured diff counts, selectable source paths, and per-provider Preview/Sync actions.
- **Advanced**: Collapsible target configuration (`additionalModels` vs `models`) per provider.
- **Invalid Settings Recovery**: Displays clear Reload and **Reset to defaults** actions if saved settings become invalid.

## Automatic Synchronization

- Enabling **Auto sync** watches selected providers' source files in the daemon—even when the settings page is closed—and restores saved preferences across plugin reloads and daemon restarts.
- **Preview only** (`dryRun: true`) never writes config or ownership, even with Auto sync on; switch to **Apply changes** to permit writes. Toggling Auto sync never silently changes Sync mode.
- Parent-directory watchers detect atomic file replacements, debounce for 1 s, and verify file metadata stability after 250 ms before applying. A 30 s periodic check reattaches watchers and catches missed events or newly created directories.
- Only mapped model changes trigger sync; unrelated config edits do not cause redundant writes.
- Read/parse failures keep existing Paseo models intact and retry after 1 s, 3 s, and 10 s.
- An empty source model list pauses automatic application; use manual preview and sync for intentional full removal.
- Preview, manual sync, and auto-sync share a single sequential queue per plugin instance. Settings are rechecked before work and again at the write boundary.
- External catalog tools (such as Magpie) must first update Claude's local settings or Codex's local cache; this plugin does not query remote catalogs.

## Model Mapping & Ownership

### Claude Code

- Reads only `settings.json` from `CLAUDE_CONFIG_DIR` (or `~/.claude` when unset/empty); does not read `settings.local.json` or provider launch env overrides.
- Collects models from `modelPicker.options` (`model`, optional `label`, `description`), then top-level `model`, then string `env` fields in order:
  - `ANTHROPIC_MODEL`
  - `ANTHROPIC_SMALL_FAST_MODEL`
  - `ANTHROPIC_DEFAULT_FABLE_MODEL`
  - `ANTHROPIC_DEFAULT_OPUS_MODEL`
  - `ANTHROPIC_DEFAULT_SONNET_MODEL`
  - `ANTHROPIC_DEFAULT_HAIKU_MODEL`
  - `CLAUDE_CODE_MODEL_CAPABILITIES` (capability rules)
- IDs are trimmed and blank IDs are skipped; the first occurrence of each ID wins. Only trimmed top-level `model` sets `isDefault`.
- Picker labels and descriptions are preserved verbatim; entries without a picker label fall back to the ID, and non-picker entries omit descriptions.
- `CLAUDE_CODE_MODEL_CAPABILITIES` rules apply in order (exact selectors, trailing `*` prefix selectors, global segments, `-cap` disabling; `[1m]` suffix ignored). Explicit `effort` enables `low`/`medium`/`high`, while `xhigh_effort` and `max_effort` add `xhigh` and `max`. A supported `effortLevel` chooses the default (otherwise `high`). When `effort` is absent or disabled, `thinkingOptions` is omitted so Paseo supplies its defaults before merging.
- Defaults to `additionalModels` to supplement Paseo's discovery. Targeting a nonempty `models` array skips Paseo's discovered catalog (existing `additionalModels` still overlay it).

### Codex

- Reads visible entries from `~/.codex/models_cache.json` (IDs, display names, descriptions, and reasoning levels). If a description starts with its display name, that leading prefix and immediate whitespace are trimmed (omitted if empty); other descriptions are kept verbatim.
- Scans the optional `~/.codex/config.toml` only for a single-line top-level `model` string before the first TOML table (missing `config.toml` leaves default unset).

### Ownership Tracking

- Stored in `$PASEO_HOME/plugin-data/model-sync/ownership.json` (fallback: `~/.paseo/plugin-data/model-sync/ownership.json`), grouped by provider and target, atomically replaced with permissions `0600`, containing no credentials.
- Source models always overwrite matching Paseo entries (**display names edited in Paseo are overwritten on the next sync**). Previously owned IDs absent from the source are removed.
- Hand-written IDs absent from the source are preserved and never claimed as owned (even if their `isDefault` flag is cleared for a source default). An existing entry sharing an ID with a source model becomes owned after a successful sync.
- First runs (no ownership file or target entry) preserve all non-source IDs. An invalid ownership file halts preview and sync. Switching targets leaves the old target untouched with its own ownership record.
- **Two-phase updates**: Before patching Paseo config via `paseo.config.patch` (full target array), ownership claims `previouslyOwned ∪ sourceIds`; after read-back verification confirms the written array matches, ownership narrows to `sourceIds`. Failures after a write explicitly report that config was already written.

## RPC Contracts

| RPC | Input | Behavior |
| --- | --- | --- |
| `model-sync.status` | `{}` | Returns plugin version, saved settings (or `settingsError` when invalid), and per-provider runtime state (`phase`, `sources`, `lastCheckedAt`, `lastSyncedAt`, `summary`, structured `counts`, `error`). |
| `model-sync.preview` | `{ provider?: "claude" \| "codex" }` | Always read only (`dryRun: true`). Reads ownership to compute removals without writing either file. |
| `model-sync.sync` | `{ provider?: "claude" \| "codex" }` | Applies changes sequentially when saved `dryRun` is `false`; writes nothing when `dryRun` is `true`. Each `ok` result includes `written: boolean`. |

## Settings Reference

| Key | Default | Meaning |
| --- | --- | --- |
| `claude` / `codex` | `true` | Enable or skip each provider |
| `claudeTarget` | `additionalModels` | `models` replaces Paseo's Claude catalog instead |
| `codexTarget` | `models` | `additionalModels` merges into Paseo's discovered catalog instead |
| `dryRun` | `true` | Preview only; never writes Paseo config or ownership |
| `autoSync` | `false` | Watch selected providers in the background according to `dryRun` |

## Project Structure

```text
shared/                     # Shared schemas, model diff helpers, settings & RPC contracts
server/
  sources/                  # Read-only Claude Code & Codex parsers
  engine.ts                 # Serialized queue, preview builder & two-phase sync executor
  auto-sync.ts              # Background watcher, debounce/stability & retry state machine
  file-monitor.ts           # Parent-directory watcher + 30 s periodic check
  connection.ts             # Verified local Paseo daemon SDK connection
  current.ts                # Current Paseo model array reader
  diff.ts                   # Pure diff & ownership set computation
  ownership.ts              # Atomic 0600 ownership persistence
  errors.ts                 # Redacted error & safe JSON/Zod helpers
  runtime.ts                # Path resolution, plugin version & status builders
client/
  messages.ts               # Bilingual translations (en / zh / zh-CN)
  format.ts                 # Timestamp, tone, field & toast formatting helpers
  use-model-sync.ts         # Settings/status/mutation controller hook
  settings.tsx              # Main Paseo settings screen
  components/               # Reusable UI primitives, provider cards & result cards
index.server.ts             # Paseo server plugin entry
index.client.tsx            # Paseo client plugin entry
```

## Development

```sh
npm install
npm run typecheck
npm test
```

Load locally (plugins run as trusted, unsandboxed code):

```sh
paseo plugin install /abs/path/to/paseo-model-sync
paseo plugin reload model-sync   # after source edits
paseo plugin logs model-sync
```
