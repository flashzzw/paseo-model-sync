# paseo-model-sync

Paseo plugin that keeps Paseo's **Claude** and **Codex** model lists in step with your local
Claude Code and Codex configuration.

> Status: step 1 (skeleton). It registers settings and a read-only `model-sync.status` RPC.
> It does not read or write any config yet.

## Direction

One way only: local tool config → Paseo.

| Source (read only) | Target |
| --- | --- |
| `~/.claude/settings.json` (`modelPicker.options`, `model`, `effortLevel`, `env.CLAUDE_CODE_MODEL_CAPABILITIES`) | `agents.providers.claude.models` in `~/.paseo/config.json` |
| `~/.codex/models_cache.json` (`models[]`), `~/.codex/config.toml` (`model`) | `agents.providers.codex.models` |

Credentials (`auth.json`, tokens, passwords) are never read.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `claude` / `codex` | `true` | Sync this provider |
| `dryRun` | `true` | Only report the diff, never write |
| `autoSync` | `false` | Watch source files and sync on change |

## Develop

```sh
npm install
npm run typecheck
npm test
```

Load locally by adding a directory plugin to `~/.paseo/config.json`:

```json
"plugins": { "model-sync": { "source": "directory", "path": "/abs/path/to/paseo-model-sync", "enabled": true } }
```

then `paseo reload`.
