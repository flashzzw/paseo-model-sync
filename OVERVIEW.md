Model Sync performs one-way synchronization from your local **Claude Code** and **Codex**
configuration into Paseo's model pickers on the daemon host.

Open **Settings → Plugins → Model Sync → Sync Settings** to inspect live status, preview diffs,
trigger manual syncs, or enable background auto-sync. The settings screen adapts to Paseo's
language (`en` / `zh-CN`) and theme.

## How it works

- **Direction**: Strictly one way (local tool config → Paseo). Source files are read only and never modified.
- **Safe by default**: Starts in **Preview only** (`dryRun: true`) with **Auto sync** off. Switch Sync mode to **Apply changes** when ready to write.
- **Background sync**: Runs in the daemon even when the settings page is closed, and restores saved preferences on plugin reload or daemon restart.
- **Error isolation**: A read or parse error in one provider does not block the other.

## What it reads

All files are read on the daemon host, read only:

- **Claude Code**: `settings.json` under `CLAUDE_CONFIG_DIR` (falling back to `~/.claude` when unset or empty; `settings.local.json` and provider launch env overrides are not read). Reads:
  - `modelPicker.options` (`model`, optional `label` and `description`)
  - Top-level `model` and `effortLevel`
  - String `env` fields: `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, and `CLAUDE_CODE_MODEL_CAPABILITIES`
- **Codex**: `~/.codex/models_cache.json` (`models[]` visibility, display names, descriptions, and reasoning levels) and the top-level `model` string before the first table in the optional `~/.codex/config.toml`.
- **Paseo**: Current model arrays for each selected provider and target via Paseo's config API.

### Privacy & security

- Never opens tool credential files (such as `~/.codex/auth.json`).
- Ignores credential fields inside Claude settings (such as `env.ANTHROPIC_AUTH_TOKEN`); values are never extracted, logged, or echoed in errors.
- Sends nothing to external services.
- Background sync connects to the local daemon using the same Paseo home's `paseo.pid` and `local-credential`, verifying daemon identity before reading or writing config.

## What it writes

Sync writes only to Paseo's provider config (`providers.<provider>.<target>`) and its own ownership
record:

- **Claude Code** (default target: `additionalModels`):
  - Collects models in order: `modelPicker.options` → top-level `model` → `env` model fields. IDs are trimmed and deduplicated (first occurrence wins); blank IDs are skipped.
  - Only top-level `model` sets `isDefault`. Picker labels and descriptions are preserved verbatim; entries without a picker label fall back to the ID, and non-picker entries omit descriptions.
  - Capability rules (`CLAUDE_CODE_MODEL_CAPABILITIES`) apply in order (`*` trailing prefix match, global segments, `-cap` disables, `[1m]` ignored). Explicit `effort` enables `low`/`medium`/`high`, while `xhigh_effort` and `max_effort` add `xhigh` and `max`; a supported `effortLevel` picks the default (otherwise `high`). Without `effort`, `thinkingOptions` is omitted so Paseo fills defaults before merging.
  - Targeting `models` replaces Paseo's discovered catalog (existing `additionalModels` still overlay it).
- **Codex** (default target: `models`):
  - Mirrors visible cache models, labels, descriptions (stripping a leading repeated display-name prefix), default model, and reasoning levels.
- **Ownership & hand-written models**:
  - Recorded per provider and target in `$PASEO_HOME/plugin-data/model-sync/ownership.json` (fallback: `~/.paseo/plugin-data/model-sync/ownership.json`), written atomically with mode `0600`.
  - Source models always take source values (including overwriting display names edited in Paseo); previously synced IDs removed from the source are removed from Paseo.
  - Hand-written IDs absent from the source are preserved (with `isDefault` cleared only if a source model is default). Without a prior ownership record for a target, existing non-source IDs are all preserved; a corrupted ownership file halts preview and sync.
  - Uses two-phase ownership updates (claim before patch → verify read-back → narrow to current source IDs) so a failed write or final save never orphans managed entries.

## Settings & automation

- **Auto sync** (default `false`): Watches parent directories to detect atomic file replacements (1 s debounce + 250 ms stability check) and runs a 30 s reattach/consistency check. Only mapped model changes trigger sync.
- **Sync mode** (default **Preview only**): Keeps `dryRun: true` until switched to **Apply changes**. Toggling Auto sync never silently changes Sync mode.
- **Providers** (Claude Code & Codex, both enabled by default): Disabling a provider leaves its existing Paseo models and ownership untouched.
- **Advanced targets**: Switch between `additionalModels` and `models` per provider. Switching targets leaves the old target untouched and uses a separate ownership record.
- **Safety behaviors**:
  - Missing or invalid source files preserve existing Paseo models and retry after 1 s, 3 s, and 10 s.
  - An empty source model list pauses automatic application; use manual preview and sync to confirm removing all managed models.
  - Preview, manual sync, and auto-sync share a single sequential queue.
  - Corrupted saved settings can be reloaded or reset to defaults directly from the settings screen.

## Limits

- Requires Paseo `>= 0.17.3` on both daemon and client.
- Background auto-sync requires the daemon's local listener and credential.
- Changes made in Paseo are not synced back to Claude Code or Codex.
- Codex's cache is updated by Codex itself; external catalog tools (such as Magpie) must first write to the local files.
