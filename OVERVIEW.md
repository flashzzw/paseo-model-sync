# Model Sync overview

Model Sync is a unified model catalog control plane for every coding agent configured or available on a Paseo daemon. It combines **Local file sync** (`file-sync`) for file-configured CLI tools with **Dynamic discovery refresh** (`discovery-refresh`) for ACP and plugin providers — without ever modifying launch `command` or `env` settings.

Open **Settings → Plugins → Model Sync → Sync Settings** to browse agents grouped by strategy, inspect live Paseo catalogs (list or raw JSON), preview/apply local file syncs, trigger dynamic discovery refreshes, clear stale static overrides, or enable daemon-side background automation. The UI follows Paseo's `en` / `zh-CN` language and theme.

## Dual-track catalog control

- **Local file sync (`file-sync`)** — Default for **Claude Code**, **Codex**, **OpenCode**, **Pi**, **Oh My Pi (OMP)**, and their custom `extends` variants. Reads local daemon-host config files read-only, deduplicates alias/context conflicts (preferring explicit `[1m]` entries in Claude), applies optional sorting (`source`, `label-asc`, or `custom` order) and per-model default thinking effort overrides, previews ordered diffs, and replaces `providers.<id>.models` (+ `additionalModels: []`) with read-back verification.
- **Dynamic discovery refresh (`discovery-refresh`)** — Default for **Antigravity**, **GitHub Copilot**, custom **ACP** providers, and standalone plugin providers (such as `agy-any`). Triggers Paseo's native `providers.refresh({ providers: [id] })` manually, on optional trigger file changes (`watchPaths`), or on a staggered periodic schedule without writing static `models`.
- **Inspect only (`inspect-only`)** — Read-only catalog inspection with no background watchers or writes.
- **Static override detection & cleanup** — If a `discovery-refresh` provider still has non-empty static `models` in Paseo config (masking dynamic discovery), Model Sync flags the conflict, pauses background refresh for that provider, and offers a confirmed one-click **Clear static override & refresh** (`models: [], additionalModels: []`).

## Catalog customization & new-session defaults

- **Manual model additions, hiding & `models.dev` lookup**: Add or edit custom models (`customModels`) and hide unwanted upstream models (`excludedModels`, restorable anytime) on any non-disabled provider — including providers without a local file source such as `codex-direct`. Search the daemon-cached `https://models.dev/` catalog on demand to auto-fill model ID, display name, description, and reasoning effort levels (`low`, `medium`, `high`, `xhigh`, `max`, etc.), or enter parameters manually offline. If an external plugin overwrites Paseo's catalog, Model Sync highlights drift and offers one-click **Re-apply rules**.
- **Deduplication**: Automatically merges duplicate model entries (including Claude explicit `[1m]` picker models vs non-`[1m]` tier alias expansions, preferring the `[1m]` entry and preserving `isDefault`).
- **Model ordering**: For `file-sync` providers, switch between **Source**, **Name A–Z**, or **Custom** order with pin-to-top and move up/down controls, with separate **Save order** and **Save & sync** actions.
- **Per-model default thinking effort**: Click any model's thinking chip directly in **Current catalog** to customize its default effort. Applied statically to `thinkingOptions[].isDefault` for `file-sync` providers and at runtime (composer + `agent.create.before`) for `discovery-refresh` providers without writing static overrides.
- **Per-provider new-session default permission mode**: Choose a default mode per provider from the modes reported by Paseo (or follow Paseo's built-in default). Pre-selected in new-session composers and applied via `agent.create.before` when unspecified; explicit user or caller choices always win.
- **Codex Direct integration**: Refresh the upstream catalog from Model Sync, even after Direct temporarily disables its provider. Direct retains its own background probe schedule and credentials. Set the default and optional review model here; imported models.dev capabilities survive saving and editing and are passed to Direct for its Codex runtime catalog. Upgrade Model Sync before Direct when updating both.

## Background automation

- **Local file auto-sync** (`autoSyncMode`): **Off**, **Preview only** (watches files and caches diffs without writing), or **Auto apply** (writes non-empty diffs and pauses automatically on empty sources). Independent of manual Preview/Sync.
- **Background discovery refresh** (`autoRefreshEnabled` + `defaultRefreshIntervalSec`): watches optional trigger files (baseline-stamped so idle reattaches never spawn ACP subprocesses) and schedules staggered periodic refreshes with backoff, isolated from the file-sync queue.

## Settings migration

Settings schema v7 adds per-provider `customModels` and `excludedModels` on top of v6's sorting/session-default fields and v5's dual-strategy fields. Saved v1–v6 settings migrate automatically without data loss.

## Safety

- Source reads stay on the daemon host. Tool credential files are never opened, and credential fields inside config files are ignored.
- Launch `command` and `env` fields are never modified.
- Server-to-client diagnostics use structured secret-free codes without raw file contents or parser excerpts.
- Background automation connects only to the local Paseo daemon over verified local transports (loopback TCP, Unix socket, or Windows named pipe).

## Limits

- Requires Paseo `>= 0.17.3` on both daemon and client.
- Background automation requires the daemon's local listener and credential.
- Changes in Paseo are not synchronized back to local tool configs.
