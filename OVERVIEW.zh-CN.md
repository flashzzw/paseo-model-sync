# Model Sync 概览

Model Sync 是 Paseo daemon 上所有编程 Agent 的统一模型目录控制面：同时支持针对本地配置文件工具的 **本地文件同步（`file-sync`）** 与针对 ACP / 动态提供方的 **动态发现刷新（`discovery-refresh`）**，且从不修改任何 provider 的启动命令（`command`）或环境变量（`env`）。

打开 **Settings → Plugins → Model Sync → Sync Settings** 即可按策略分组浏览全部 Agent、查看 Paseo 实时模型目录（支持列表与原始 JSON 切换）、预览与写入本地文件同步、触发动态发现刷新、一键清除遮蔽动态发现的静态覆盖，或按需启用后台自动化。界面自动跟随 Paseo 的 `en` / `zh-CN` 语言与主题。

## 双轨模型目录控制

- **本地文件同步（`file-sync`）** — 默认适用于 **Claude Code**、**Codex**、**OpenCode**、**Pi**、**Oh My Pi (OMP)** 及基于它们 `extends` 的自定义 provider。仅只读解析 daemon 主机上的本地配置文件，预览有序差异，并将完整模型列表写入 `providers.<id>.models`（同时清空 `additionalModels`）并执行回读校验。
- **动态发现刷新（`discovery-refresh`）** — 默认适用于 **Antigravity**、**GitHub Copilot**、自定义 **ACP** 以及独立插件 provider（如 `agy-any`）。支持手动触发、监听可选触发文件（`watchPaths`，如 Antigravity 默认监听 Magpie 设置与适配器文件）及后台错峰定时触发 Paseo 原生 `providers.refresh`，绝不写入静态 `models`。
- **仅查看目录（`inspect-only`）** — 纯只读模式，不启动后台监听，也不写入配置。
- **静态覆盖冲突检测与一键清除** — 当处于 `discovery-refresh` 模式的 Agent 在 Paseo 配置中残留非空静态 `models` 导致遮蔽动态发现时，插件会自动发出告警、暂停该 Agent 的后台刷新，并在二次确认后提供一键 **清除静态覆盖并立即刷新**（仅写入 `models: []` 与 `additionalModels: []`）。

## 目录定制、手动增删与 `models.dev` 查询

- **手动增删与隐藏模型**：支持对任意未停用的 Paseo Agent（含无本地源文件的 `codex-direct`、动态发现或仅查看 Agent）手动添加/编辑自定义模型（`customModels`），以及删除自定义模型或隐藏已有上游模型（`excludedModels`，后续同步不会回弹，可随时一键恢复）。若外部插件刷新覆盖了 Paseo 目录，插件会自动检测偏差并提供一键 **重新应用规则**。
- **`models.dev` 参数自动填充**：由 daemon 宿主机按需拉取并本地缓存 `https://models.dev/api.json`（支持 ETag / 304 与离线缓存兜底），在客户端提供实时搜索与提供方筛选，选中模型后自动填充模型 ID、显示名称、描述及推理思考强度选项（如 `low` / `medium` / `high` / `xhigh` / `max`），同时支持完全离线手动填写；仅写入 Paseo 的 `providers.<id>.models`，绝不修改本机 CLI 配置或 `command` / `env`。
- **自动去重、排序与新会话默认设置**：支持源目录自动去重（含 Claude `[1m]` 显式项优先）、`file-sync` 模型排序（源顺序 / 名称 A–Z / 自定义）、单模型默认思考强度与单 Agent 新会话默认权限模式。

## 后台自动化

- **本地文件自动同步**（`autoSyncMode`）：支持 **关闭**、**仅自动预览**（监听文件变化并缓存差异，不写入）与 **自动写入**（仅自动写入非空差异，遇空源自动暂停保护目录），独立于手动预览/同步。
- **后台自动刷新动态目录**（`autoRefreshEnabled` + `defaultRefreshIntervalSec`）：启用后监听触发文件（基线校验避免空闲重连误触发子进程）并按错峰周期与失败退避调度刷新；运行在独立并发为 1 的刷新队列中，不会阻塞文件同步。

## 设置迁移

设置 schema v7 在 v5（双轨策略）与 v6（排序、默认思考强度与新会话默认权限模式）之上新增每个 Agent 的 `customModels` 与 `excludedModels`。已保存的 v1–v6 设置会自动无损迁移。

## 安全性

- 源读取与触发监听完全在 daemon 主机本地完成；从不打开凭据文件，忽略配置文件中的密钥与令牌字段。
- 从不改动任意 provider 的 `command` 或 `env`。
- 服务端与客户端之间仅传递结构化诊断码与安全参数，不泄露原始文件内容或解析摘录。
- 后台自动化仅通过经校验的本机传输（本地回环 TCP、Unix socket 或 Windows 命名管道）连接本地 Paseo daemon。

## 限制

- daemon 与客户端均需 Paseo `>= 0.17.3`。
- 后台自动化依赖 daemon 的本地监听器与本地凭据。
- Paseo 中的改动不会反向写回本机工具配置。
