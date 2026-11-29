Model Sync keeps Paseo's model pickers in step with the local Claude Code and Codex configuration
on the daemon machine. Select Claude, Codex or both, preview differences, and synchronize manually
or automatically from **Settings → Plugins → Model Sync → Settings**.

Automatic synchronization runs in the daemon and continues after you close the page. Start in
Preview only mode to inspect changes without writing; Apply changes allows automatic additions,
updates and removal of previously managed models. The auto-sync switch never changes this mode.

## What it reads

Everything is read from the daemon host, read only:

- Codex: `~/.codex/models_cache.json` (model list and reasoning levels) and the default `model` in
  the optional `~/.codex/config.toml`, before the first TOML table.
- Paseo: the current model list for the selected provider and target through its config API.
- Claude: `settings.json` under `CLAUDE_CONFIG_DIR`, or `~/.claude` when unset or empty. It reads
  `modelPicker.options` (`model`, optional `label` and `description`), the top-level `model` and
  `effortLevel`, and string values from `env.ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`,
  `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`,
  `ANTHROPIC_DEFAULT_HAIKU_MODEL` and `CLAUDE_CODE_MODEL_CAPABILITIES`. It does not read
  `settings.local.json`. The directory comes from the plugin process environment; provider launch
  overrides are not consulted. Preview shows the source path, which can differ from Paseo's own
  discovery path when the directory is overridden or explicitly empty.

It never reads tool credential files such as `~/.codex/auth.json`. Credential fields inside Claude
settings, such as `env.ANTHROPIC_AUTH_TOKEN`, are ignored and never extracted for synchronization
or output. Logs and errors do not include configuration values or credentials. Nothing is sent
to an external service. Background synchronization uses the same Paseo home's `paseo.pid` and
`local-credential` to connect to its local daemon, and verifies the daemon identity before writing.

## What it writes

Manual and automatic sync write model entries through Paseo's config API. They never edit Claude Code or Codex
configuration. Codex defaults to `models`, replacing the provider's catalog with the computed
list, including retained hand-written entries. Labels, descriptions, model defaults and reasoning
levels come from the source. Codex descriptions have a repeated display-name prefix removed;
Claude picker descriptions are preserved verbatim.

Claude defaults to `additionalModels`, filling gaps in Paseo's own discovery with extra picker
models, display names, descriptions, xhigh/max capability settings and the default thinking level.
Models are collected from the picker, then the top-level model, then the model env fields listed
above. IDs are trimmed and deduplicated, keeping the first occurrence; blank IDs are skipped.
Only the top-level `model` selects the default model. Entries without a picker label use the ID,
which can replace a built-in display name. Non-picker entries omit descriptions; `additionalModels`
preserves existing descriptions when merging, while a nonempty `models` target skips discovery
and does not inherit those descriptions. Existing `additionalModels` still overlay `models`.

Explicit `effort` capability enables low/medium/high, with xhigh and max added only when
`xhigh_effort` and `max_effort` are enabled. A supported `effortLevel` selects the thinking default,
otherwise high is used. Without enabled `effort`, Paseo supplies thinking options before merging:
the built-in definition for recognized IDs, or low/medium/high/max with default high for custom IDs.
This can override custom options already in `models`; omission does not disable thinking.
Global and matching per-model capability rules apply in order; later rules
override earlier rules, trailing `*` matches a prefix and `-cap` disables a capability.

Sync overwrites source-matched model entries, including display names you edited in Paseo, and
removes previously synced IDs that disappear from the source. Hand-written IDs absent from the
source are preserved. A hand-written entry with the same ID as a source model becomes managed by
the plugin. A source default clears the default flag on retained entries to keep one default.

Ownership is recorded separately for each provider and target in
`$PASEO_HOME/plugin-data/model-sync/ownership.json`, falling back to
`~/.paseo/plugin-data/model-sync/ownership.json` when `PASEO_HOME` is unset or empty. Missing
ownership preserves existing IDs absent from the source; an invalid file stops the operation.
The file is atomically replaced with permissions `0600`. Before a config write, it records the
source IDs together with previously owned IDs. Once Paseo's returned model list matches the
proposed result, it narrows ownership to the current source IDs. A failed patch or read-back
retains the earlier record. Errors after a write identify that the configuration has already
been written.

`model-sync.preview` always reports added, changed, removed, unchanged and retained IDs without
writing. `model-sync.sync` uses the saved dry-run setting and reports whether config was written.
`model-sync.status` reports the selected settings and runtime state. The settings page exposes
these operations, per-provider controls, source paths, latest check/sync and error messages.

## Settings

- Claude and Codex: include each provider in preview and sync or skip it. Both on by default.
- Target: write to `models` (Codex default) or `additionalModels` (Claude default). Changing targets
  leaves the old target untouched and uses a separate ownership record.
- Dry run: on by default. While on, sync writes nothing at all. Turn it off to apply changed
  model lists. Preview always stays read only, regardless of this setting.
- Auto sync: off by default. Detects selected source-file changes, including atomic replacements,
  and checks again every 30 seconds. Closing the page does not stop it. Reload and daemon restart
  restore saved preferences. Deselecting a provider does not remove its existing models.

Missing or invalid source files preserve the current models and are retried. An empty source model
list pauses automatic application; preview and manual sync remain available for intentional
removal of all managed models. Errors are isolated by provider. Disabling automation cancels queued
work; a config patch already in flight may finish. Runtime history resets when the plugin restarts.

## Limits

Requires Paseo 0.17.3 or later on the daemon and client. Automatic synchronization requires the
daemon's local listener and credential. One way only: changes made in Paseo are not copied
back to Claude Code or Codex. The Codex model cache is rewritten by Codex itself, so the list in
Paseo follows whatever Codex last fetched. Magpie changes must first reach the local files;
the plugin does not query Magpie's remote catalog.
