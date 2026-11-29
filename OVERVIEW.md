Model Sync keeps Paseo's model pickers in step with the local Claude Code and Codex configuration
on the daemon machine. Codex preview and manual synchronization are available now. Claude support
is planned for step 4 and currently returns a skipped result.

## What it reads

Everything is read from the daemon host, read only:

- Codex: `~/.codex/models_cache.json` (model list and reasoning levels) and the default `model` in
  the optional `~/.codex/config.toml`, before the first TOML table.
- Paseo: the current model list for the selected provider and target through its config API.
- Planned Claude support: `~/.claude/settings.json`, including `modelPicker.options`, the default
  `model`, and supported effort levels from `CLAUDE_CODE_MODEL_CAPABILITIES`.

It never reads credential files such as `~/.codex/auth.json`. Logs and errors do not include
configuration values or credentials. Nothing is sent to an external service.

## What it writes

Manual sync writes model entries through Paseo's config API. It never edits Claude Code or Codex
configuration. Codex defaults to `models`, replacing the provider's catalog with the computed
list, including retained hand-written entries. Labels, descriptions, model defaults and reasoning
levels come from the source. A display name repeated at the start of a description is removed.

The planned Claude target is `additionalModels`, filling gaps such as extra `modelPicker` models
and reasoning levels while retaining Paseo's own discovery of `model` and `ANTHROPIC_DEFAULT_*`.

Sync overwrites source-matched model entries, including display names you edited in Paseo, and
removes previously synced IDs that disappear from the source. Hand-written IDs absent from the
source are preserved. A hand-written entry with the same ID as a source model becomes managed by
the plugin. A source default clears the default flag on retained entries to keep one default.

Ownership is recorded separately for each provider and target in
`$PASEO_HOME/plugin-data/model-sync/ownership.json`, falling back to
`~/.paseo/plugin-data/model-sync/ownership.json` when `PASEO_HOME` is unset or empty. Missing
ownership preserves existing IDs absent from the source; an invalid file stops the operation.
The file is atomically replaced with permissions `0600`. It is updated after a config write only
when Paseo's returned model list matches the proposed result. Errors after a write identify that
the configuration has already been written.

`model-sync.preview` always reports added, changed, removed, unchanged and retained IDs without
writing. `model-sync.sync` uses the saved dry-run setting and reports whether config was written.
`model-sync.status` reports the selected settings. These operations currently use plugin RPCs.

## Settings

- Claude and Codex: include each provider in preview and sync or skip it. Both on by default; Claude
  currently returns a skipped result.
- Target: write to `models` (Codex default) or `additionalModels` (Claude default). Changing targets
  leaves the old target untouched and uses a separate ownership record.
- Dry run: on by default. While on, sync writes nothing at all. Turn it off to apply changed
  model lists. Preview always stays read only, regardless of this setting.
- Auto sync: off by default and not implemented in this version.

## Limits

Requires Paseo 0.17.3 or later on the daemon. One way only: changes made in Paseo are not copied
back to Claude Code or Codex. The Codex model cache is rewritten by Codex itself, so the list in
Paseo follows whatever Codex last fetched.
