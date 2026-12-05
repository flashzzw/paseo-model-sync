---
status: accepted
---

# Keep a Seam on Sources Only, Not on the Write Target

Although Model Sync is designed to expand across coding agents, we introduce a **Source Format** `seam` only on the read side and intentionally keep Paseo as a single concrete write target without a Target `adapter` `seam`. Sources already have 6+ real `adapter` implementations (`claude`, `codex`, `opencode`, `pi`, `omp`, `antigravity-magpie`, `paseo-models-json`), whereas there is only one write target today; adding a second `seam` for one adapter would be speculative indirection. Each **Source Format** `adapter` produces a Paseo-SDK-independent **Model Catalog** so a Target `seam` can be extracted cheaply if a second host target is ever added.
