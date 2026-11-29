# paseo-model-sync

Paseo plugin that keeps Paseo's **Claude** and **Codex** model lists in step with your local
Claude Code and Codex configuration.

Codex preview and manual synchronization are available through `model-sync.preview` and
`model-sync.sync`. Claude support is planned for step 4; Claude requests currently return
`skipped`. Automatic file watching is not implemented yet.

## Direction

One way only: local tool config → Paseo.

| Source (read only) | Target |
| --- | --- |
| `~/.claude/settings.json` (`modelPicker.options`, `model`, `env.CLAUDE_CODE_MODEL_CAPABILITIES`), planned for step 4 | `agents.providers.claude.additionalModels` (fills gaps; Paseo already discovers `model` and `ANTHROPIC_DEFAULT_*`) |
| `~/.codex/models_cache.json` (`models[]`), `~/.codex/config.toml` (`model`) | `agents.providers.codex.models` |

The daemon's config API exposes these targets as `providers.<provider>.<target>`. The plugin
reads source files on the daemon host, never edits them, and never opens credential files such
as `auth.json`. No configuration is sent to an external service. Errors identify operations or
invalid field paths without quoting configuration values, credentials, or raw SDK errors.

## Preview and sync

Call `model-sync.preview` with `{ "provider": "codex" }`, or `{}` to report every provider.
The result always has `dryRun: true`, even when the saved setting is false. Each provider reports
an `ok` diff (added, removed, changed fields, unchanged, and kept IDs), `skipped`, or `error`.
Disabled providers are skipped; Claude reports that its implementation is planned for step 4.
Preview reads the actual ownership file to identify removals, and never writes either file.

Call `model-sync.sync` with the same input to apply changes. Its top-level `dryRun` reflects the
saved setting, which defaults to `true`. Each `ok` result contains the preview fields plus
`written`, indicating whether the provider's configuration was patched successfully. Turn off
`dryRun` in the plugin settings before applying a changed model list. All providers and sync
calls execute sequentially to avoid overlapping read/patch/ownership updates.

For a change, sync sends the complete proposed target array through `paseo.config.patch` because
Paseo replaces arrays rather than merging them. It checks the returned config before recording
ownership. A failed patch or mismatched read-back returns `error` without updating ownership;
the latter explicitly reports that the configuration has already been written. If saving the
ownership file fails after a successful patch, the error also states that the config was written.

With `dryRun` on, sync writes nothing: neither config nor ownership. With it off and config
already matching, sync returns `written: false` without patching, and only repairs or initializes
the ownership file if needed.

Ownership is recorded in two phases. Before patching, the file is updated to claim every source ID
(plus IDs already owned); after a verified read-back it is narrowed to exactly the source IDs. If
the final write fails, the file still covers every model the plugin wrote, so a later sync can
remove them rather than mistaking them for hand-written entries. Preview and sync share one queue,
so a preview never observes a half-finished sync. `model-sync.status` reports the saved provider, target, dry-run and auto-sync settings.

## Model mapping and ownership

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
| `autoSync` | `false` | Reserved for watching source files; not implemented yet |

Requires Paseo 0.17.3 or later. The Codex cache is maintained by Codex, so synchronization follows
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
