# Model Sync

One-way synchronization of local coding-agent model configurations into Paseo provider catalogs on the daemon host.

## Language

**Provider**:
An agent entry configured or available on the local Paseo daemon, whether built-in, derived via `extends`, ACP-based, or plugin-registered.
_Avoid_: Kind, agent kind, sync target

**Source Format**:
A self-contained definition of how to locate, watch, and parse a particular local configuration format into a **Model Catalog**, decoupled from any single **Provider** ID.
_Avoid_: Source kind, tool type, parser kind

**Provider Binding**:
The resolved association between a Paseo **Provider** and either an active **Source Format** (syncable) or a catalog-only state (inspectable without a bound local source).
_Avoid_: Runtime provider, target record

**Model Catalog**:
An ordered collection of models—along with each model's display metadata, default flag, and thinking options—produced by a **Source Format** or held by Paseo for a **Provider**.
_Avoid_: Model list, cache, preset list

**Source Override**:
A per-**Provider** configuration specifying an explicit source file path and/or **Source Format** that takes precedence over automatic source discovery.
_Avoid_: Custom path, manual source

**Source Registry**:
The catalog of available **Source Format** definitions that resolves each discovered Paseo **Provider** into a **Provider Binding** and publishes each format's declarative metadata.
_Avoid_: Runtime loader, provider manager, source factory

**Auto-Sync Mode**:
The host-level background policy (`off`, `preview`, or `apply`) that governs whether local source file changes trigger no action, automatic preview, or automatic Paseo catalog writes, independent of manual actions.
_Avoid_: Dry-run mode, sync mode

**Sync Coordinator**:
The single server-side coordinator owning **Provider** discovery, source file monitoring, serialized preview and sync execution, and live runtime status updates.
_Avoid_: Sync engine, auto-sync service, background worker
