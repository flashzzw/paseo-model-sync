# paseo-model-sync

A Paseo plugin that inspects every coding agent configured or available on a Paseo daemon and performs one-way model catalog synchronization from local tool settings into Paseo's provider configuration.

Supported native source formats:
- **Claude Code** (`claude-settings`)
- **Codex** (`codex`)
- **OpenCode** (`opencode`, v1 `provider` & v2 `providers` JSON/JSONC)
- **Pi** (`pi`, `models.json` + optional `settings.json`)
- **Oh My Pi / OMP** (`omp`, `models.yml`/`yaml`/`json` + optional `config.yml`/`yaml`)
- **Antigravity / Magpie** (`antigravity-magpie`)
- **Paseo Models JSON** (`paseo-models-json`, generic format for any custom or ACP agent)

Built-in agents without a stable local model file — such as **GitHub Copilot** (`copilot`) and unbound custom ACP providers — appear as **Catalog only** by default so you can still inspect their live Paseo model catalog, or bind a `Paseo Models JSON` (or other) source format and path at any time.

Manage agents, preview diffs, apply updates, or configure background auto-sync from **Settings → Plugins → Model Sync → Sync Settings**. The bilingual `en` / `zh-CN` UI communicates over `model-sync.status`, `model-sync.status.watch`, `model-sync.preview`, and `model-sync.sync`.

## Install

With plugins enabled on your Paseo daemon (`>= 0.17.3` on both daemon and client):

```sh
paseo plugin install github:flashzzw/paseo-model-sync
```

Git installation runs `npm ci --omit=dev --ignore-scripts` to install locked runtime dependencies (`@getpaseo/client`, `smol-toml`, `ws`, `yaml`). New installations start with **Auto sync** set to **Off** (`autoSyncMode: "off"`).

Install Model Sync separately on each Linux, WSL, or Windows daemon whose models you want to manage. Each installation resolves that daemon's own providers, launch environment, and local files.

## Replacement model

Source files are read only on the daemon host. Each enabled provider writes only its own target, `providers.<provider-id>.models`. For example, a custom `claude-work` provider that extends `claude` automatically inherits the `claude-settings` format and writes `providers.claude-work.models`.

An applied sync replaces that provider's complete model list in source order. The plugin sends one config patch containing the new `models` array and `additionalModels: []`, then reads both fields back and succeeds only when `models` matches in content and order and `additionalModels` is empty.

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

## Source formats and provider binding

Model Sync decouples **Provider Binding** (which Paseo provider ID is shown and what target it writes) from **Source Format** (how local files are discovered and parsed). See [GLOSSARY.md](./GLOSSARY.md) and [`docs/adr/`](./docs/adr/) for the architecture decisions.

Binding priority for each provider:
1. Explicit user override (`providers.<id>.sourceFormat` and optional `sourcePath`).
2. Built-in or `extends` base provider mapping (`claude`, `codex`, `opencode`, `pi`, `omp`).
3. Legacy compatibility mapping for `antigravity` → `antigravity-magpie`.
4. Fallback to **Catalog only** (inspect Paseo models, no background watching, opt-in via format override).

| Format ID | Agent family | Default discovery on daemon host | Accepted override extensions |
| --- | --- | --- | --- |
| `claude-settings` | **Claude Code** | `<CLAUDE_CONFIG_DIR>/settings.json` or `~/.claude/settings.json` | `.json` |
| `codex` | **Codex** | `<CODEX_HOME>` or `~/.codex` (`config.toml` + catalog / `models_cache.json`) | `.toml`, `.json` |
| `opencode` | **OpenCode** | `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, or `XDG_CONFIG_HOME/opencode/opencode.{jsonc,json}` | `.jsonc`, `.json` |
| `pi` | **Pi** | `<PI_CODING_AGENT_DIR>` or `~/.pi/agent` (`models.json` + optional `settings.json`) | `.json`, `.jsonc` |
| `omp` | **Oh My Pi** | `<PI_CODING_AGENT_DIR>` or `~/.omp/agent` (`models.{yml,yaml,json}` + optional `config.{yml,yaml}`) | `.yml`, `.yaml`, `.json` |
| `antigravity-magpie` | **Antigravity / Magpie** | `~/.gemini/antigravity-cli/magpie-settings.json` | `.json` |
| `paseo-models-json` | **Paseo Models JSON** | None (explicit `sourcePath` required) | `.json` |

Every adapter fails closed when custom wrapper scripts, inline config env vars (e.g. `OPENCODE_CONFIG_CONTENT`), or explicit CLI profile/settings flags make automatic path resolution ambiguous — prompting you to pick an explicit source override file in the agent's detail modal.

## Settings (Schema v4)

| Key | Default | Meaning |
| --- | --- | --- |
| `autoSyncMode` | `"off"` | Background watch behavior: `"off"`, `"preview"` (watch & cache diffs without writing), or `"apply"` (watch & apply non-empty diffs). |
| `providers.<id>.enabled` | `true` for auto-bound syncable agents; `false` for catalog-only agents | Enable or disable syncing this provider. |
| `providers.<id>.sourceFormat` | Automatic | Bind a specific source format adapter to this provider. |
| `providers.<id>.sourcePath` | Automatic | Point this provider to a specific local file on the daemon host. |

Settings v1, v2, and v3 migrate losslessly to v4:
- Legacy `autoSync: false` → `autoSyncMode: "off"`.
- Legacy `autoSync: true, dryRun: true` → `autoSyncMode: "preview"`.
- Legacy `autoSync: true, dryRun: false` → `autoSyncMode: "apply"`.
- Legacy top-level `claude`, `codex`, and `antigravity` booleans merge into `providers.<id>.enabled` (per-provider values take precedence).

### RPC & subscription contracts

| Contract | Kind | Behavior |
| --- | --- | --- |
| `model-sync.status` | RPC | Returns version, host platform, `autoSyncMode`, monotonic `catalogVersion`, `settingsError`, `discoveryError`, registered `formats`, per-provider binding & runtime status, and cached `lastResults`. |
| `model-sync.status.watch` | Subscription | Streams live `StatusSnapshot` updates whenever settings, watchers, sync results, or `catalogVersion` change. |
| `model-sync.preview` | RPC | Read-only diff for one provider or all enabled syncable providers. |
| `model-sync.sync` | RPC | Applies the full-replacement catalog patch for one provider or all enabled syncable providers. |

## Privacy and security

- Reads local tool configuration strictly on the daemon host. Never opens credential files (`auth.json`, `.env`, `local-credential`, etc.) and ignores API keys or tokens inside multi-purpose config files.
- Structured diagnostics (`{ code, params }`) cross the server ↔ client boundary without raw file contents, secrets, or parser excerpts.
- Sends nothing to external services.
- Background sync connects only to the local daemon for the same Paseo home using verified local transports (loopback TCP, Unix socket, or Windows named pipe).

## Project structure

```text
GLOSSARY.md                 # Domain terminology
docs/adr/                   # Architecture Decision Records (ADR-0001..0004)
shared/                     # Schemas, model overlay merge, settings v4, diagnostics, RPC contracts
server/
  sources/                  # Deep Source Registry + 7 SourceFormatAdapter modules
  coordinator.ts            # Deep Sync Coordinator (queue, incremental watchers, live push)
  file-monitor.ts           # Parent-directory watcher and periodic consistency check
  connection.ts             # Verified local Paseo daemon connection
  diff.ts                   # Ordered model diff computation
  errors.ts                 # Secret-free ModelSyncError & structured diagnostic helpers
client/
  workspace-state.ts        # Pure in-process roster, confirmation, and filter projections
  catalog.ts                # Paseo config + snapshot catalog parsing (overlay deduplication)
  diagnostics.ts            # Bilingual structured diagnostic & format label rendering
  messages.ts               # Bilingual en / zh-CN message catalog
  use-model-sync.ts         # Thin React controller hook (subscription + RPC)
  settings.tsx              # Settings screen & confirmation modal
  components/               # ProviderRoster, ProviderDetailModal, ModelList, UI primitives
index.server.ts             # Thin Paseo server plugin entry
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
