---
status: accepted
---

# Treat Copilot as Catalog-Only Instead of Adding a Native File Adapter

Paseo's built-in `copilot` **Provider** launches `copilot --acp` and discovers its **Model Catalog** dynamically from GitHub Copilot over ACP without reading a local model list file. Rather than inventing a fragile parser over internal Copilot state caches, `copilot` is surfaced as a catalog-only **Provider Binding** by default so users can inspect its Paseo catalog and optionally attach a **Source Override** (such as `paseo-models-json`) when they want to manage `providers.copilot.models` explicitly.
