# paseo-model-sync

Paseo plugin that keeps Paseo's **Claude** and **Codex** model lists in step with your local
Claude Code and Codex configuration.

> Status: step 2 (read-only Codex preview). It registers settings, `model-sync.status`, and
> `model-sync.preview`. Preview reads the Codex model cache, the optional top-level model in
> `config.toml`, and Paseo's configured model list. It never writes configuration.

## Direction

One way only: local tool config → Paseo.

| Source (read only) | Target |
| --- | --- |
| `~/.claude/settings.json` (`modelPicker.options`, `model`, `env.CLAUDE_CODE_MODEL_CAPABILITIES`) | `agents.providers.claude.additionalModels` (fills gaps; Paseo already discovers `model` and `ANTHROPIC_DEFAULT_*`) |
| `~/.codex/models_cache.json` (`models[]`), `~/.codex/config.toml` (`model`) | `agents.providers.codex.models` |

Credentials (`auth.json`, tokens, passwords) are never read.

## Preview

Call `model-sync.preview` with `{ "provider": "codex" }`, or `{}` to report every provider.
The result always has `dryRun: true`, even when the saved setting is false. Each provider reports
an `ok` diff (added, removed, changed fields, unchanged, and kept IDs), `skipped`, or `error`.
Disabled providers are skipped; Claude reports that its implementation is planned for step 4.

The optional Codex config is scanned only for a single-line top-level `model` string before the
first TOML table. No complete TOML parser is included. A missing cache or malformed cache returns
an error that identifies the file. A missing `config.toml` leaves the default model unset.

Ownership tracking starts in step 3. For now, existing Paseo IDs absent from the source are kept.
Matching IDs take the source values in the preview. A source default also clears the default flag
from kept entries in the proposed result, so they appear under both `kept` and `changed`.
Writing and automatic synchronization are not implemented in this step.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `claude` / `codex` | `true` | Sync this provider |
| `claudeTarget` | `additionalModels` | `models` replaces Paseo's Claude catalog instead |
| `codexTarget` | `models` | `additionalModels` merges into the discovered catalog instead |
| `dryRun` | `true` | Only report the diff, never write |
| `autoSync` | `false` | Watch source files and sync on change |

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
