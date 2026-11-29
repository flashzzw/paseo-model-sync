Model Sync previews how Paseo's Codex model list differs from the local Codex model cache on the
daemon machine. It reports added, changed, removed, unchanged, and retained model IDs without
writing configuration. Claude synchronization and applying changes are planned for later steps.

## What it reads

Everything is read from the daemon host, read only:

- Codex: `~/.codex/models_cache.json` (model list and reasoning levels) and the default `model` in
  the optional `~/.codex/config.toml`, before the first TOML table.
- Paseo: the current model list for the selected provider and target through its config API.

It never reads credential files such as `~/.codex/auth.json`, and it never logs tokens, keys or
passwords. Nothing is sent off the machine.

## What it writes

This version writes nothing. Preview always returns a dry run. Ownership tracking is not yet
implemented, so existing IDs absent from Codex are retained. Matching IDs are compared with the
source values; when Codex supplies a default, retained entries lose their default flag in the
proposed result only.

## Settings

- Claude and Codex: include each provider in previews or skip it. Both on by default; Claude
  currently returns a skipped result.
- Target: compare against `models` (Codex default) or `additionalModels` (Claude default).
- Dry run: on by default. Previews stay read only even when this setting is off.
- Auto sync: off by default and not implemented in this version.

## Limits

Requires Paseo 0.17.3 or later on the daemon. One way only: changes made in Paseo are not copied
back to Claude Code or Codex. The Codex model cache is rewritten by Codex itself, so the list in
Paseo follows whatever Codex last fetched.
