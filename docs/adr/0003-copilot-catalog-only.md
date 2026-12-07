---
status: superseded
superseded-by: 0005-dual-track-catalog-control.md
---

# Treat Copilot as Catalog-Only Instead of Adding a Native File Adapter

Paseo's built-in `copilot` **Provider** launches `copilot --acp` and discovers its **Model Catalog** dynamically from GitHub Copilot over ACP without reading a local model list file. Rather than inventing a fragile parser over internal Copilot state caches, `copilot` was initially surfaced as a catalog-only **Provider Binding** so users could inspect its Paseo catalog and optionally attach a **Source Override** (`paseo-models-json`) when managing `providers.copilot.models` explicitly.

Superseded by [ADR-0005](./0005-dual-track-catalog-control.md): `copilot` and other ACP/dynamic providers now default to the `discovery-refresh` **Catalog Strategy**, preserving the "never parse internal ACP caches" invariant while letting users trigger and schedule Paseo's native dynamic discovery refresh.
