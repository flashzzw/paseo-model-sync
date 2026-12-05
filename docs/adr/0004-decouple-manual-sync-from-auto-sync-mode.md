---
status: accepted
---

# Decouple Manual Sync from Background Auto-Sync Mode

Settings v4 replaces the coupled `(dryRun, autoSync)` pair with a single background **Auto-Sync Mode** (`"off" | "preview" | "apply"`), while manual `previewRpc` is always read-only and manual `syncRpc` always writes without being blocked by a persisted global `dryRun` flag. Coupling manual writes to a persisted global mode forced a settings save round-trip just to apply a previewed diff and risked firing unintended background writes when toggling out of preview mode while auto-sync was enabled. Safety is preserved by keeping the empty-source pause guard on background `"apply"`, guiding users through preview-to-apply, and confirming unpreviewed or model-removing direct manual syncs in the UI.
