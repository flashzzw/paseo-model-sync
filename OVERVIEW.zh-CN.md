# Model Sync 概览

Model Sync 将本机的 **Claude Code**、**Codex** 和 **Antigravity/Magpie** 模型配置同步到 daemon 主机上对应的 Paseo provider 目录。每个 Linux、WSL 或 Windows daemon 可以有自己的安装和设置。

打开 **Settings → Plugins → Model Sync → Sync Settings** 可以查看实时状态、预览每个 provider 同步后在 Paseo 中的模型列表、执行同步，或启用后台自动同步。设置界面跟随 Paseo 的 `en` / `zh-CN` 语言和主题。

## 同步的工作方式

- 同步严格单向：从本机工具配置到 Paseo。源文件只读，绝不修改。
- 每个 provider 写入自己的 `providers.<provider-id>.models`，包括扩展受支持 provider 的自定义 ID。
- 应用同步会按源顺序替换完整的 provider 目录。插件在一次操作中把 `models` 补丁为源列表，并将 `additionalModels` 置为空数组。
- 源中缺失的条目会被删除。新增和变更的条目会写入。仅顺序变化也会应用。
- 即使 `models` 数组已经匹配，也会清除旧的 `additionalModels` 覆盖层。
- 插件会回读补丁响应，只有当 `models` 在内容和顺序上匹配且覆盖层为空时才报告成功。
- Paseo 启动时处于 **仅预览**（`dryRun: true`），**自动同步**关闭，三个 provider 全部启用。预览始终保持只读。切换自动同步不会改变同步模式。
- 禁用某个 provider 不会改动它当前的 Paseo 目录。

### 空目录

手动同步遇到空的本机源时，会写入 `models: []` 和 `additionalModels: []`。Paseo 随后使用 provider 的发现结果作为生效目录，因此选择器仍可能包含 provider 发现的模型，且没有额外覆盖层。后台自动同步在源为空时暂停，不会自动执行删除。

## 来源

Model Sync 使用所选 daemon 上的 provider 定义和发现。Claude Code 使用 provider 或 daemon 设置的 `CLAUDE_CONFIG_DIR`，默认 `~/.claude`。Codex 使用 `CODEX_HOME` 或 `~/.codex`。Antigravity 读取 `~/.gemini/antigravity-cli/magpie-settings.json`。这些路径相对于 daemon 账户的主目录。Provider inspector 会显示每个解析出的来源。每个 provider 的源文件覆盖可以指向 JSON 设置或目录文件，也可以指向 Codex 配置 TOML。

### Claude Code

普通模式依次读取 `modelPicker.options`、顶层 `model`，然后读取受支持的 `ANTHROPIC_*` 模型字段。ID 会去除首尾空白，空白 ID 被跳过，重复项保留第一个。Picker 的描述和非空标签会保留。缺失或空白的标签使用模型 ID。顶层 model 提供默认标记，能力规则可以添加思考级别。

当 `modelPicker.replaceBuiltInOptions` 为 `true` 时，目录使用 picker 选项和配置的默认值。路由默认值保留其配置 ID，包括任何 `[1m]` 后缀。如果该 ID 不在 picker 中，则第一个匹配的层级提供其位置、标签和描述。具有相同路由 ID 的条目共用一行，保留配置默认值或 picker 顺序中的第一个条目。上下文和 effort 后缀用于区分路由。

Picker 中名为 `opus`、`sonnet`、`haiku` 或 `fable` 的条目是层级选择器，Magpie 会通过 `ANTHROPIC_DEFAULT_<TIER>_MODEL` 路由它们。插件保留其 picker 标签，并在描述后追加 `→ <routed model>`，以便共享同一标签的多个层级在 Paseo picker 和预览中仍可区分。

### Codex

读取普通的 `config.toml`，包括 `model`、`model_reasoning_effort` 和 `model_catalog_json`。配置的目录优先于 `models_cache.json`，支持相对于配置文件以及 `~/` 的路径，并在缺失或无效时安全失败。没有配置目录时使用 `models_cache.json`。使用显式 Codex `--profile` 启动时，需要为预期文件提供源覆盖。

### Antigravity/Magpie

从 `customModelsConfig.customModels` 读取 `magpie/<modelName>` 基础行和 `magpie/<modelName>:<level>` 预设行。裸 `modelName` 成为 Paseo ID。每个 Magpie 模型都需要基础行，配置的预设会与 `default` 一起成为思考选项。

Antigravity ACP 启动器必须声明并接受插件发布到 Paseo 的相同裸模型 ID。插件不会检查或验证启动器。使用 `AGY_LLM_GATEWAY_MODELS` 的启动器应在每次启动时从配置的基础行派生列表，将所选模型放在首位，并通过 ACP 暴露配置的思考预设。

## 设置迁移

设置版本 3 保留旧的 provider 开关、`dryRun` 和 `autoSync`，并支持每个 provider ID 的独立偏好。

## 安全性

- 源读取保留在 daemon 主机上。从不打开工具凭据文件，忽略类似 Claude 凭据的环境值。
- RPC 输出和 UI 错误包含路径和安全的解析器消息，不包含原始文件内容或解析器摘录。
- 插件不向外部服务发送任何内容。
- 后台同步使用同一 Paseo home 的本地 daemon `paseo.pid` 和 `local-credential`，验证 daemon 身份，并使用本地 TCP、Unix socket 或 Windows 命名管道。
- 读取和解析失败会保留当前 Paseo 目录，并在 1 秒、3 秒和 10 秒后重试。

## 限制

- 需要 daemon 和客户端上的 Paseo `>= 0.17.3`。
- 后台自动同步需要 daemon 的本地监听器和凭据。
- Paseo 中的变更不会同步回 Claude Code、Codex 或 Antigravity。
- 外部目录工具必须在 Model Sync 运行前更新对应的本机源。
