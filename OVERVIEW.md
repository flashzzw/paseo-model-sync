Model Sync keeps the Claude and Codex model pickers in Paseo in step with the models you have
already configured for Claude Code and Codex on the daemon machine.

## What it reads

Everything is read from the daemon host, read only:

- Claude Code: `~/.claude/settings.json`, the `modelPicker` list, the default `model`, and the
  effort levels each model supports (`CLAUDE_CODE_MODEL_CAPABILITIES`).
- Codex: `~/.codex/models_cache.json` (model list and reasoning levels) and the default `model` in
  `~/.codex/config.toml`.

It never reads credential files such as `~/.codex/auth.json`, and it never logs tokens, keys or
passwords. Nothing is sent off the machine.

## What it writes

Model entries in Paseo's own config, under `agents.providers.claude` and `agents.providers.codex`,
through Paseo's config API. It never edits Claude Code or Codex configuration.

- Claude: Paseo already lists the models named in `settings.json` (`model` and the
  `ANTHROPIC_DEFAULT_*` variables). Model Sync only fills the gaps, such as extra `modelPicker`
  models, their labels and their effort levels, as `additionalModels`, so Paseo's own list stays.
- Codex: the cached model list with labels and reasoning levels.

The plugin remembers which model IDs it wrote and only changes those. Entries you added by hand are
left alone.

## Settings

- Claude and Codex: sync each provider or not. Both on by default.
- Dry run: report what would change without writing. On by default.
- Auto sync: watch the source files and sync when they change. Off by default.

## Limits

Requires Paseo 0.17.3 or later on the daemon. One way only: changes made in Paseo are not copied
back to Claude Code or Codex. The Codex model cache is rewritten by Codex itself, so the list in
Paseo follows whatever Codex last fetched.
