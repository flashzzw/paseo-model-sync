# Model Sync 概览

Model Sync 可以查看 Paseo daemon 上所有已配置或可用的编程 Agent，并将本机工具的模型配置单向同步到 Paseo 的 provider 目录。

原生支持 **Claude Code**、**Codex**、**OpenCode**、**Pi**、**Oh My Pi (OMP)**、**Antigravity/Magpie** 以及通用的 **Paseo 模型 JSON** 源格式。像 **GitHub Copilot** 和未绑定源的自定义 **ACP** Agent 默认以 **仅查看目录** 显示，既可直接浏览其在 Paseo 中的实时模型，也可随时绑定自定义源格式与路径开启同步。

打开 **Settings → Plugins → Model Sync → Sync Settings** 即可浏览全部 Agent、查看实时 Paseo 模型目录（支持列表与原始 JSON 切换）、预览差异、手动同步或启用后台自动同步。界面自动跟随 Paseo 的 `en` / `zh-CN` 语言与主题。

## 同步的工作方式

- 同步严格单向：仅读取 daemon 主机上的本机源文件，绝不修改源文件。
- 每个 provider 仅写入自己的 `providers.<provider-id>.models`，包括自定义 `extends` 变体。
- 应用同步按源顺序完整替换目录（同时将 `additionalModels` 置为 `[]`），并在回读确认完全匹配后才报告成功。
- **手动预览**始终只读；**手动同步**始终执行写入（未先预览、包含删除模型或清空覆盖层时会弹出轻量确认）。
- **后台自动同步**独立于手动操作，支持三种模式：**关闭**、**监听并预览**（监听文件变化并缓存差异但不写入）、**监听并自动写入**（仅在非空源变化时自动写入，遇到空源自动暂停保护目录）。

## Agent 绑定与源格式

- 自动匹配的 Agent（**Claude Code**、**Codex**、**OpenCode**、**Pi**、**Oh My Pi**、**Antigravity** 及基于它们 `extends` 的自定义 provider）默认自动绑定对应源格式并启用同步。
- 任意 Agent 都可在详情弹窗顶部折叠源状态条中修改 **源格式** 与 **源文件覆盖路径**，或一键恢复自动识别。
- 内置通用 **Paseo 模型 JSON** 格式，方便自定义或 ACP Agent 从标准 JSON 模型列表（`PaseoModel[]` 或 `{ "models": [...] }`）同步。
- 当启动器使用自定义包装脚本、内联配置环境变量或显式 profile 参数导致无法安全推断文件时，适配器会安全失败并提示设置覆盖路径。

## 设置迁移

设置 schema v4 统一使用 `autoSyncMode` 与 `providers.<id>`（`enabled` / `sourceFormat` / `sourcePath`）。已保存的 v1、v2 和 v3 设置会自动无损迁移。

## 安全性

- 源读取完全在 daemon 主机本地完成；从不打开凭据文件，忽略配置文件中的密钥与令牌字段。
- 服务端与客户端之间仅传递结构化诊断码与安全参数，不泄露原始文件内容或解析摘录。
- 后台同步仅通过经校验的本机传输（本地回环 TCP、Unix socket 或 Windows 命名管道）连接本地 Paseo daemon。

## 限制

- daemon 与客户端均需 Paseo `>= 0.17.3`。
- 后台自动同步依赖 daemon 的本地监听器与本地凭据。
- Paseo 中的改动不会反向写回本机工具配置。
