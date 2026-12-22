# Memory Together 内部实现契约

> 旧版记录，仅供追溯。现行设计见[产品需求](PRD.md)、[架构](architecture.md)、[界面](ui-design.md)和[测试与验收](testing.md)。

## 数据目录与状态

- 数据根目录：`memoryDataDirectory(env = process.env)`，值为 `$DSH_HOME/memory-together`；默认 `DSH_HOME` 为 `~/.dsh`。
- 记忆目录：`memoryFilesDirectory(env)`，值为 `<数据根目录>/memory`。
- 状态文件：`<数据根目录>/state.json`，只保存 `{ "enabled": boolean }`；不存在时默认开启。
- 导出 `memoryEvents`（事件发射器，`change` 事件携带 enabled）。进程内同一模块实例通过它通知运行期注入开关变化。
- 导出 `isMemoryEnabled(env)`、`setMemoryEnabled(enabled, env)`；设置状态时原子写 `state.json` 并发出 `change`。
- 不读取、不写入旧的 `$DSH_HOME/explore-together` 目录。

## `memory-store.mjs`

导出：`ROOTS`、`LIMITS`、`DEFAULT_DESCRIPTION`、`MemoryError`、`memoryDataDirectory`、`memoryFilesDirectory`、`memoryStatePath`、`isMemoryEnabled`、`setMemoryEnabled`、`memoryEvents`、`MemoryStore`。

`ROOTS` 固定顺序为 `material.md`、`relations.md`、`identity.md`、`history.md`、`ability.md`、`interests.md`、`values.md`、`activities.md`、`possibilities.md`，默认英文标题与提示词中的九个英文主题一一对应，默认 `description` 为 `No entries yet.`。

`LIMITS` 起步值：`name: 60`、`description: 200`、`index: 3000`、`file: 32000`、`total: 500000`、`readPage: 8000`、`searchPageSize: 20`、`path: 320`、`operations: 100`、`query: 200`。

`new MemoryStore({ env = process.env } = {})` 暴露 `dataDir`、`root`（记忆目录）、`archiveRoot`（`memory/.archive`）、`journalRoot`（`<数据目录>/.journal`）。

公共方法：

- `ensure()`：幂等创建目录、九份根模板、缺失的 `MEMORY.md`；返回 `summary()`。
- `summary()`：返回 `{ index, roots: [{ path, name, description }], totalChars, limits }`。
- `readIndex()`：返回当前生成的 `MEMORY.md` 字符串。
- `readActive(path)`：读取活动文件，返回 `{ ok:true, path, content, version, name?, description? }` 或 `{ ok:false, error, message }`。根文件返回正文（不含 front matter）与 `name`、`description`；子文件 `content` 为完整内容。`MEMORY.md`、归档、隐藏段、根外路径一律拒绝。
- `recall(args)`：返回普通对象结果，不抛业务错误。
  - 无参数：`{ ok:true, path:"MEMORY.md", content:<index> }`。
  - `path` 与可选 `cursor`：`{ ok:true, path, content, version, name?, description?, nextCursor? }`；正文按 Unicode 码点分页，页大小 `LIMITS.readPage`。
  - `query` 与可选 `cursor`：`{ ok:true, query, results:[{ path, name?, description?, snippet }], nextCursor? }`；每页 `LIMITS.searchPageSize` 条，只搜活动文件，排除 `MEMORY.md`、归档和日志。
  - 错误：`{ ok:false, error:"invalid_request"|"invalid_path"|"invalid_cursor"|"not_found"|"archived"|... , message }`。`path` 与 `query` 互斥；游标只能续读同一目标。
- `write(args)`：一次提交 `args.operations`（1–`LIMITS.operations` 个操作），全部成功或全部不生效。返回 `{ ok:true, changed:[...], indexUpdated:true }` 或 `{ ok:false, error, message, details? }`。
  - `create`: `{ action:"create", path, content }`：仅创建子文件，不覆盖已有路径，不创建九份根文件。
  - `replace`: `{ action:"replace", path, content, name?, description? }`：根文件 `content` 是正文（不含 front matter），子文件是完整内容；根的 `name`/`description` 可省略以保留旧值。
  - `append`: `{ action:"append", path, text, name?, description? }`：追加到根正文或子文件末尾。
  - `patch`: `{ action:"patch", path, oldText, newText, replaceAll?, name?, description? }`：精确替换；未找到报 `text_not_found`，多于一处且未设 `replaceAll` 报 `ambiguous_match`。
  - `setMeta`: `{ action:"setMeta", path, name?, description? }`：只更新根文件的标题/描述，至少提供一个字段。
  - `move`: `{ action:"move", from, to }`：移动/重命名子文件或子目录；根文件、`MEMORY.md`、归档、日志不可移动；目标已存在时报 `conflict`。
  - `delete`: `{ action:"delete", path }`：把子文件或子目录移入 `.archive/`（同名冲突用时间戳后缀），返回归档后的路径；根文件不可删除。
- `listArchive()`：`{ ok:true, items:[{ path, originalPath, kind:"file", size }] }`，递归列出归档中的每个叶子文件；`path` 形如 `.archive/relations/family.md`，`originalPath` 为原活动相对路径。
- `restoreArchive(path)`：按 `listArchive()` 返回的叶子 `path` 恢复文件（必要时重建父目录）；原活动路径已存在时报 `conflict`，归档项缺失时报 `not_found`。
- `removeArchive(path)`：按 `listArchive()` 返回的叶子 `path`（或归档目录路径）永久删除；不得影响其他归档项。
- `clearAll()`：删除活动内容与归档，重新初始化九份根模板和索引；保留记忆开关状态；返回 `{ ok:true }`。

文件格式与规则：

- 根文件使用 UTF-8 Markdown 和严格的两字段 front matter，第一行 `---`，包含 `name: "<JSON 字符串>"`、`description: "<JSON 字符串>"`，`---` 后空行加正文。工具从不要求模型手写 front matter。
- 子文件是任意 UTF-8 Markdown；拒绝空路径、非 `.md`、绝对路径、反斜杠、`..`、空段、以 `.` 开头的段、超出长度或控制字符的路径；路径总长上限 320 字符，单个路径段不超过 255 UTF-8 字节（跨平台文件系统限制）；根目录外一律拒绝；不跟随符号链接/reparse point（包括 Windows junction）。
- 生成的 `MEMORY.md` 只包含九个根条目的相对路径、标题和 `description`，不含正文、时间或子文件。真实写入后重建。若索引超过 `LIMITS.index`，报 `index_too_long` 并返回需缩短的条目。
- 单个根正文/子文件超过 `LIMITS.file` 报 `file_too_long`；全量活动记忆正文总字符数超过 `LIMITS.total` 报 `total_too_long`；超限不静默截断。
- 一次写入完成后，最终活动树中的相对 `.md` 链接必须能解析到存在的活动文件（或本批新文件）；否则整批失败 `dangling_link`。
- 写入使用临时文件、`.journal/<opId>/` 写前日志与恢复记录：准备、应用、提交标记，再清理日志；启动或 `ensure()` 时恢复未完成批处理。读取始终看到完整旧版或新版。

## `memory-tools.mjs`

导出 `MEMORY_TOOL_NAMES = ["memory_recall", "memory_write"]`、`RECALL_DESCRIPTION`、`WRITE_DESCRIPTION`、`createMemoryTools(store)`。

`memory_recall` 参数：`path?`、`query?`、`cursor?`。只读，调用 `store.recall(args)`。

`memory_write` 参数：`operations`（必填数组，元素含 `action` 与对应字段：`path`、`from`、`to`、`content`、`text`、`oldText`、`newText`、`replaceAll`、`name`、`description`）。调用 `store.write(args)`。

两个工具均使用 `defineTool`，`host: "independent"`，输出字符串 schema 并渲染为单个文本块；所有业务失败以 JSON 字符串 `{ ok:false, ... }` 返回。英文 `description` 与 `guidance.md` 的英文说明一致。

## `runtime.mjs`

导出 `name = "memory-together-runtime"`、`inject = ["agentPresets","tools","systemPrompt","agents"]`、`DEFAULT_PRESET_IDS`、`CHAT_TOOL_ALLOWLIST`、`createChatToolRoot`、`resolvePresetIds`、`resolveAgentPreset`、`apply`。

- 允许预设：`standard`、`chat`、`ptc`、`minimal`、`cordis`；`config.presets` 可覆盖，空数组禁用注入。
- 监听 `agent/created`、`agent-preset/selected`、`agent/status`；读取实际预设优先 `ctx.agentPresets.composedPreset(agent.ctx)`，再回退 `presetForSession(agent.session)`。
- 每 Agent 在一个 `agent.ctx.effect` 中注册 `required: true`、`interpolate: false`、`order: 500`、名称 `memory-together` 的上下文（`guidance.md` + 当前 `MEMORY.md`，不含正文）以及两个工具。失败回滚并只告警；卸载/HMR 释放注入并清理监听。
- `chat`：首轮 `agent/status === "running"` 时在 Agent 作用域安装过滤型 `NativeToolRegistry`，只允许 `web_search`、`web_fetch` 和两个记忆工具；root 随 Agent 生命周期保留，用 `Symbol.for("memory-together.runtime.chat-roots")` WeakSet 防止 HMR 重复设置。
- `memoryEvents.change` 到达时重新同步：关闭立即释放当前 Agent 的工具/上下文，开启后恢复已知 Agent；关闭时新 Agent 不注入。
- 上下文只追加 `MEMORY.md` 索引，不含任何根文件/子文件正文。

## `index.mjs`

导出 `name = "memory-together-settings"`、`inject = ["webServer"]`、`apply(ctx)`。

- 激活时幂等初始化空记忆（`store.ensure()`），不抛异常阻断设置页。
- 唯一路由：`POST /memory-together/settings`，`auth: "required"`；必须带请求头 `X-Memory-Together-Settings: 1`、合法同源 Origin/Sec-Fetch-Site；请求体 JSON ≤ 4096 字节；只返回 JSON，错误只给稳定错误码（`invalid_request`、`not_found`、`conflict`、`internal` 等）。
- 动作：`space`、`file-read`、`search`、`archive-list`、`archive-restore`、`archive-delete`、`clear`、`on`、`off`。
  - `space` → `{ enabled, memory: <summary>, archiveCount }`；
  - `file-read` (`path`) → `{ file: <readActive 结果> }`；读取失败按错误码返回 HTTP 状态；
  - `search` (`query`) → `store.recall({query})` 的结果；
  - `archive-list` → `{ items }`；
  - `archive-restore` (`path`) → `store.restoreArchive(path)` 的结果；
  - `archive-delete` (`path`) → `store.removeArchive(path)` 的结果；
  - `clear` → 清空后返回 `{ ok:true }`；
  - `on` / `off` → 设置开关，返回 `{ enabled }`（失败时对应错误码）。
- 客户端在修改类动作后重新请求 `space` 刷新页面。
- 不提供旧路由、档案、证据、活动动作。

## `client.js`

- `window.__ModuleLoader__.load({ id: "dsh-memory-together", factory(require) { ... } })`，只使用 `require("react")`；loader 模块 id 与 npm 包名一致，避免宿主重复加载时报重复 factory。
- 只注册 `settings.section`：`id: "memory-together"`、`order: 15`、`label: () => "Memory Together"`；不注册任何对话或会话头部 slot。
- 经 `/memory-together/settings` 和 `X-Memory-Together-Settings: 1` 调用 API；页面有「记忆」「管理」区域：
  - 记忆：九张主题卡片（标题/description）、点击读取正文、返回、搜索；
  - 管理：记忆开关、已归档列表（恢复/永久删除）、清空全部记忆（本地确认）。
- 正文只读；无手工编辑框；无记忆提示、确认框（清空确认除外，位于设置页）或引用界面。使用 DSH 主题变量并保持可用键盘焦点。
