# Model Sync overview

Model Sync lets you inspect every coding agent configured or available on a Paseo daemon and synchronize local tool model catalogs one way into Paseo's provider configuration.

Supported native source formats include **Claude Code**, **Codex**, **OpenCode**, **Pi**, **Oh My Pi (OMP)**, **Antigravity/Magpie**, and generic **Paseo Models JSON**. Agents without a local model file (such as **GitHub Copilot** and unbound custom **ACP** providers) stay visible as **Catalog only** so you can inspect their live Paseo models or bind a source format at any time.

Open **Settings → Plugins → Model Sync → Sync Settings** to browse agents, inspect live Paseo catalogs (list or raw JSON), preview diffs, apply syncs, or enable daemon-side background auto-sync. The UI follows Paseo's `en` / `zh-CN` language and theme.

## How a sync works

- Synchronization is strictly one way, from local daemon-host files to Paseo. Source files are read only.
- Each provider writes only its own `providers.<provider-id>.models`, including custom `extends` variants.
- An applied sync replaces the complete provider catalog in source order (`models` + `additionalModels: []`) and verifies the read-back matches before reporting success.
- **Manual Preview** is always read-only; **Manual Sync** always applies (with a quick confirmation when syncing without a preview or when removing/clearing models).
- **Auto-sync mode** controls background file watching independently: **Off**, **Watch & preview** (caches diffs without writing), or **Watch & auto-apply** (automatically writes non-empty diffs and pauses on empty sources).

## Provider binding and sources

- Auto-bound agents (**Claude Code**, **Codex**, **OpenCode**, **Pi**, **Oh My Pi**, **Antigravity**, and any custom `extends` variant) automatically select their matching source format and default enabled state.
- Any provider can override its **Source format** and **Source path** inside its detail modal, or reset back to automatic resolution in one click.
- Built-in **Paseo Models JSON** lets custom or ACP agents sync from a standard JSON model list (`PaseoModel[]` or `{ "models": [...] }`).
- Every adapter fails closed when custom wrapper scripts, inline config env vars, or explicit profile flags prevent safe path resolution.

## Settings migration

Settings schema v4 stores `autoSyncMode` and per-provider `{ enabled, sourceFormat, sourcePath }` under `providers.<id>`. Saved v1, v2, and v3 settings migrate automatically without losing toggles or overrides.

## Safety

- Source reads stay on the daemon host. Tool credential files are never opened, and credential fields inside config files are ignored.
- Server-to-client diagnostics use structured secret-free codes and localized messages without raw file contents or parser excerpts.
- Background sync connects only to the local Paseo daemon over verified local transports (loopback TCP, Unix socket, or Windows named pipe).

## Limits

- Requires Paseo `>= 0.17.3` on both daemon and client.
- Background auto-sync requires the daemon's local listener and credential.
- Changes in Paseo are not synchronized back to local tool configs.
