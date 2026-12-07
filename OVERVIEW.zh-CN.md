# Model Sync 概览

Model Sync 是 Paseo daemon 上所有编程 Agent 的统一模型目录控制面：同时支持针对本地配置文件工具的 **本地文件同步（`file-sync`）** 与针对 ACP / 动态提供方的 **动态发现刷新（`discovery-refresh`）**，且从不修改任何 provider 的启动命令（`command`）或环境变量（`env`）。

打开 **Settings → Plugins → Model Sync → Sync Settings** 即可按策略分组浏览全部 Agent、查看 Paseo 实时模型目录（支持列表与原始 JSON 切换）、预览与写入本地文件同步、触发动态发现刷新、一键清除遮蔽动态发现的静态覆盖，或按需启用后台自动化。界面自动跟随 Paseo 的 `en` / `zh-CN` 语言与主题。

## 双轨模型目录控制

- **本地文件同步（`file-sync`）** — 默认适用于 **Claude Code**、**Codex**、**OpenCode**、**Pi**、**Oh My Pi (OMP)** 及基于它们 `extends` 的自定义 provider。仅只读解析 daemon 主机上的本地配置文件，预览有序差异，并将完整模型列表写入 `providers.<id>.models`（同时清空 `additionalModels`）并执行回读校验。
- **动态发现刷新（`discovery-refresh`）** — 默认适用于 **Antigravity**、**GitHub Copilot**、自定义 **ACP** 以及独立插件 provider（如 `agy-any`）。支持手动触发、监听可选触发文件（`watchPaths`，如 Antigravity 默认监听 Magpie 设置与适配器文件）及后台错峰定时触发 Paseo 原生 `providers.refresh`，绝不写入静态 `models`。
- **仅查看目录（`inspect-only`）** — 纯只读模式，不启动后台监听，也不写入配置。
- **静态覆盖冲突检测与一键清除** — 当处于 `discovery-refresh` 模式的 Agent 在 Paseo 配置中残留非空静态 `models` 导致遮蔽动态发现时，插件会自动发出告警、暂停该 Agent 的后台刷新，并在二次确认后提供一键 **清除静态覆盖并立即刷新**（仅写入 `models: []` 与 `additionalModels: []`）。

## 后台自动化

- **本地文件自动同步**（`autoSyncMode`）：支持 **关闭**、**仅自动预览**（监听文件变化并缓存差异，不写入）与 **自动写入**（仅自动写入非空差异，遇空源自动暂停保护目录），独立于手动预览/同步。
- **后台自动刷新动态目录**（`autoRefreshEnabled` + `defaultRefreshIntervalSec`）：启用后监听触发文件（基线校验避免空闲重连误触发子进程）并按错峰周期与失败退避调度刷新；运行在独立并发为 1 的刷新队列中，不会阻塞文件同步。

## 设置迁移

设置 schema v5 新增 `autoRefreshEnabled`、`defaultRefreshIntervalSec` 以及各 Agent 的 `strategy`、`refreshIntervalSec`、`watchPaths`。已保存的 v1–v4 设置会自动无损迁移：显式配置过 `sourceFormat` 或 `sourcePath` 的 Agent 保留在 `file-sync`，未覆盖的 `antigravity` 自动切换至 `discovery-refresh`。

## 安全性

- 源读取与触发监听完全在 daemon 主机本地完成；从不打开凭据文件，忽略配置文件中的密钥与令牌字段。
- 从不改动任意 provider 的 `command` 或 `env`。
- 服务端与客户端之间仅传递结构化诊断码与安全参数，不泄露原始文件内容或解析摘录。
- 后台自动化仅通过经校验的本机传输（本地回环 TCP、Unix socket 或 Windows 命名管道）连接本地 Paseo daemon。

## 限制

- daemon 与客户端均需 Paseo `>= 0.17.3`。
- 后台自动化依赖 daemon 的本地监听器与本地凭据。
- Paseo 中的改动不会反向写回本机工具配置。
