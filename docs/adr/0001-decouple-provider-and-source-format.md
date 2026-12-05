---
status: accepted
---

# Decouple Provider Identity from Source Format

Model Sync binds each discovered Paseo **Provider** to a **Source Format** `adapter` rather than maintaining a 1:1 provider-ID-to-parser enum. Built-in Paseo providers and their `extends` chains resolve automatically to their native **Source Format**, arbitrary ACP or plugin providers can explicitly select any registered **Source Format** (including `paseo-models-json`) via `providers.<id>.sourceFormat`, and `id === "antigravity"` keeps a compatibility default binding to `antigravity-magpie` so existing installations continue working without manual migration.

## Considered Options

- **1:1 Provider-ID enum**: simpler for the original 3 agents, but fails on custom ACP providers (such as `agy-any` extending `"acp"`) and forces every new agent or gateway format to touch settings, RPC, server, and client enums.
- **Remove the `antigravity` compatibility default entirely**: cleaner on paper, but breaks zero-config upgrades for existing Antigravity/Magpie installations.
