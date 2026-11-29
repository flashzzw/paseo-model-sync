# paseo-model-sync

Paseo plugin that keeps Paseo's **Claude** and **Codex** model lists in step with your local
Claude Code and Codex configuration.

Choose Claude and/or Codex in **Settings → Plugins → Model Sync → Settings**. Preview and manual
synchronization are available there and through `model-sync.preview` / `model-sync.sync`.
Optional automatic synchronization runs on the daemon, even when the settings page is closed.

## Install

With plugins enabled on your Paseo daemon:

```sh
paseo plugin install github:flashzzw/paseo-model-sync
```

Git installation runs `npm ci --omit=dev --ignore-scripts` to install the locked runtime SDK
dependencies. Open **Settings → Plugins → Model Sync** to choose providers and synchronization
mode. Automatic synchronization starts disabled, and the default mode is preview only.

## Direction

One way only: local tool config → Paseo.

| Source (read only) | Target |
| --- | --- |
| `<CLAUDE_CONFIG_DIR>/settings.json`, falling back to `~/.claude/settings.json` (model picker, default model, model env fields and effort settings listed below) | `agents.providers.claude.additionalModels` (fills gaps in Paseo's own discovery) |
| `~/.codex/models_cache.json` (`models[]`), `~/.codex/config.toml` (`model`) | `agents.providers.codex.models` |

The daemon's config API exposes these targets as `providers.<provider>.<target>`. The plugin
reads source files on the daemon host, never edits them, and never opens tool credential files such
as `auth.json`. For unattended operation it reads the same Paseo home's `paseo.pid` and
`local-credential` to authenticate a local SDK connection, verifying the daemon identity before
accessing config. No configuration is sent to an external service. Errors identify operations or
invalid field paths without quoting configuration values, credentials, or raw SDK errors.

## Automatic synchronization

The **Auto sync** switch enables background detection for the selected providers. **Preview only**
keeps `dryRun=true`: both automatic and manual sync report differences without writing config or
ownership. Select **Apply changes** to permit writes. Enabling automation never silently changes
the mode. Existing settings survive the upgrade; a new installation starts with automation off
and preview only. Deselecting a provider leaves its existing models and ownership untouched.

Each selected provider is checked when automation starts, when its target/mode changes, and when
it is re-enabled. Parent-directory watches detect atomic file replacements, coalesce events for
one second, and sample file metadata again after 250 ms before applying. A 30-second check also
reattaches watches and catches missed events or directories created later. Only mapped model
changes trigger sync; unrelated config changes do not cause repeated writes.

Read/parse failures leave existing models intact, retry after 1, 3 and 10 seconds, then wait for
the next event or periodic check. An empty model list pauses automatic application; use manual
preview to inspect intentional removal of all source models before manually syncing. One
provider's error does not prevent the other's work. The settings page shows each source path,
latest check, latest successful synchronization, summary and error. Activity timestamps belong
to the current plugin process and reset on reload/restart.

Manual actions, preview and automatic writes share one queue. Settings are rechecked before work
and at the write boundary. Turning automation/provider selection off cancels queued automatic
work; an already issued atomic config patch may finish. Cleanup releases watches and timers.
Reload and daemon restart restore automation from saved preferences without requiring the UI.

Magpie must first update Claude's local settings or Codex's local model cache. This plugin does
not fetch Magpie's remote catalog. Automatic connections require a local TCP/IPC listener and
the daemon's local credential; connection failures are shown in provider status and retried.

## Preview and sync

Call `model-sync.preview` with `{ "provider": "claude" }`, `{ "provider": "codex" }`, or `{}` to report every provider.
The result always has `dryRun: true`, even when the saved setting is false. Each provider reports
an `ok` diff (added, removed, changed fields, unchanged, and kept IDs), `skipped`, or `error`.
Disabled providers are skipped.
Preview reads the actual ownership file to identify removals, and never writes either file.

Call `model-sync.sync` with the same input to apply changes. Its top-level `dryRun` reflects the
saved setting, which defaults to `true`. Each `ok` result contains the preview fields plus
`written`, indicating whether the provider's configuration was patched successfully. Turn off
`dryRun` in the plugin settings before applying a changed model list. All providers and sync
calls execute sequentially to avoid overlapping read/patch/ownership updates.

For a change, sync sends the complete proposed target array through `paseo.config.patch` because
Paseo replaces arrays rather than merging them. It checks the returned config before finalizing
ownership. A failed patch or mismatched read-back returns `error` and retains the ownership intent
recorded before the patch; a read-back mismatch explicitly reports that the configuration has
already been written. If saving the ownership file fails after a successful patch, the error
also states that the config was written.

With `dryRun` on, sync writes nothing: neither config nor ownership. With it off and config
already matching, sync returns `written: false` without patching, and only repairs or initializes
the ownership file if needed.

Ownership is recorded in two phases. Before patching, the file is updated to claim every source ID
(plus IDs already owned); after a verified read-back it is narrowed to exactly the source IDs. If
the final write fails, the file still covers every model the plugin wrote, so a later sync can
remove them rather than mistaking them for hand-written entries. Preview and sync share one queue,
so a preview never observes a half-finished sync. `model-sync.status` reports the saved provider,
target, dry-run and auto-sync settings plus per-provider runtime state.

## Model mapping and ownership

Claude reads only `settings.json` from the plugin process's `CLAUDE_CONFIG_DIR`, or `~/.claude`
when that variable is unset or empty; it does not read `settings.local.json` or consult provider
launch environment overrides. Preview reports the actual source path. Paseo's own discovery can
use a different path when a provider overrides the directory or the variable is explicitly empty.
The plugin uses `modelPicker.options` (`model`,
optional `label` and `description`), top-level `model` and `effortLevel`, and these string-valued
`env` fields:

- `ANTHROPIC_MODEL`
- `ANTHROPIC_SMALL_FAST_MODEL`
- `ANTHROPIC_DEFAULT_FABLE_MODEL`
- `ANTHROPIC_DEFAULT_OPUS_MODEL`
- `ANTHROPIC_DEFAULT_SONNET_MODEL`
- `ANTHROPIC_DEFAULT_HAIKU_MODEL`
- `CLAUDE_CODE_MODEL_CAPABILITIES`

Models are collected from the picker first, then the top-level default, then the model env fields
in the order above. IDs are trimmed, blank IDs are skipped, and the first occurrence of each ID
wins. Picker labels and descriptions are preserved verbatim, including descriptions that begin
with the label. Entries without a picker label use the ID, which can replace a friendly built-in
label in Paseo. Non-picker entries omit descriptions. Only the trimmed top-level `model` selects
a default, including when that ID first appears in the picker.

Claude defaults to `additionalModels` to supplement Paseo's discovery of the top-level and env
models with extra picker models, display names, descriptions and effort settings. Paseo merges
these entries by ID, retaining existing descriptions when the source omits them. Capability rules apply in order,
with exact model selectors, trailing `*` prefix selectors, global segments and `-cap` disabling.
Model matching ignores `[1m]` markers. Explicit `effort` enables low/medium/high; `xhigh_effort`
and `max_effort` add xhigh and max respectively. A supported `effortLevel` selects the default;
otherwise high is selected. If `effort` is absent or disabled, `thinkingOptions` is omitted. Before
merging, Paseo fills it from the built-in model definition for recognized IDs, or low/medium/high/max
with default high for custom IDs. Omitting it therefore does not disable thinking or preserve custom
options in an existing `models` entry. These additions cover the fields Paseo does not discover
itself, including xhigh and the custom max/default effort configuration.

When Claude targets a nonempty `models` array, Paseo skips its discovered catalog, so omitted
descriptions are not inherited from discovery. Any existing `additionalModels` still overlay that
array. Switching targets does not clear the old array; its entries can continue to affect the picker.

Credential fields such as `env.ANTHROPIC_AUTH_TOKEN` are ignored: their values are never extracted
for synchronization or included in results, logs or errors. Invalid JSON reports only the file
path and failure type; invalid structure reports field paths and validation messages without
quoting values. A missing or invalid Claude settings file returns a provider error.

The optional Codex config is scanned only for a single-line top-level `model` string before the
first TOML table. No complete TOML parser is included. A missing cache or malformed cache returns
an error that identifies the file. A missing `config.toml` leaves the default model unset.
Visible cache entries supply IDs, display names and reasoning levels. When a description starts
with its display name, that prefix and the whitespace immediately following it are removed; an
empty result is omitted. Other descriptions are kept verbatim.

The plugin's ownership file is `$PASEO_HOME/plugin-data/model-sync/ownership.json`, or
`~/.paseo/plugin-data/model-sync/ownership.json` when `PASEO_HOME` is unset or empty. It has a
version and model IDs grouped by provider and target; it contains no credentials. Writes use a
temporary file in the same directory and an atomic rename, with file permissions `0600`.

Models present in the source take the source's values. **Editing a synced display name in Paseo
does not protect it: the next sync overwrites it from the source.** If a previously owned ID
disappears from the source, sync removes it. Hand-written IDs absent from the source are retained
and never added to ownership, even when their default flag must be cleared for a source default.
An existing entry with the same ID as a source model is treated as that source model and becomes
owned after a successful sync.

Without an ownership file or a record for the selected provider/target, existing IDs absent from
the source are all preserved. An invalid ownership file fails preview and sync instead of being
treated as a first run. Changing targets uses that target's separate ownership record and leaves
the old target untouched. The plugin never places ownership markers inside Paseo model entries.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `claude` / `codex` | `true` | Sync this provider |
| `claudeTarget` | `additionalModels` | `models` replaces Paseo's Claude catalog instead |
| `codexTarget` | `models` | `additionalModels` merges into the discovered catalog instead |
| `dryRun` | `true` | Report changes without writing config or ownership |
| `autoSync` | `false` | Watch selected providers and synchronize according to `dryRun` |

Requires Paseo 0.17.3 or later on both daemon and client for the settings screen. The Codex cache is maintained by Codex, so synchronization follows
the last catalog Codex fetched. There is no reverse synchronization from Paseo to either tool.

## Develop

```sh
npm install
npm run typecheck
npm test
```

Load locally (plugins are trusted, unsandboxed code):

```sh
paseo plugin install /abs/path/to/paseo-model-sync
paseo plugin reload model-sync   # after source edits
paseo plugin logs model-sync
```
