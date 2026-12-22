# Memory Together 实现方案与分阶段任务清单

> 旧版记录，仅供追溯。现行设计见[产品需求](PRD.md)、[架构](architecture.md)、[界面](ui-design.md)和[测试与验收](testing.md)。
>
> 基线：作为全新插件建设，不复用旧工具名、旧数据路径、旧数据库或旧界面标识。现有 `dsh-explore-together` 的记忆数据不迁移、不读取、不转换；新插件从空记忆开始。

## 1. 目标与非目标

### 1.1 目标

Memory Together 是 DSH 的长期记忆插件。它让模型在正常对话中自然形成并维护一份对用户的持续理解，用户不需要知道记忆在何时被读取或更新。

- 每轮只自动注入记忆索引：九类主题的标题和 `description`。正文不进入常驻上下文。
- 模型按需调用 `memory_recall` 读取正文或搜索；只有两个模型工具，另一个是负责全部修改的 `memory_write`。
- 新增、改写、合并、移动、归档和删除都由模型根据对话自行判断，不要求用户先说“记住”，不要求原话、证据、来源标注，也不请求确认。
- 用户主动打开设置页时，可以查看、搜索、删除、恢复或清空记忆，以及开关记忆。日常对话界面不出现记忆提示。
- 允许记忆长得足够深：九个主题根文件可以承载不断更新的整体认识，详细内容可以放在任意层级的子文件中；索引保持短小。

### 1.2 本期不做

- 不兼容旧工具名、旧上下文名、旧路由、旧请求头、旧包名或旧数据目录。
- 不导入、不读取、不合并旧 `explore-together` 数据；不提供迁移工具。
- 不保留系统控制工具和单独的组织/整理工具；模型只使用 `memory_recall` 与 `memory_write`。
- 不要求原话证据、引用标记、来源字段、工具回执、活动事件账本或操作审计页面。
- 不提供多档案、档案切换、会话绑定、向量检索、外部模型整理、云同步或加密。
- 不在对话中增加记忆状态条、确认弹窗、记住提示、引用浮层或“已更新记忆”之类消息。

## 2. 命名与全新边界

### 2.1 名称

| 项目 | 采用值 |
| --- | --- |
| 产品名称 | Memory Together |
| 中文说明中的称呼 | Memory Together（长期记忆插件） |
| 仓库与目录 | `memory-together` |
| npm 包名 | `dsh-memory-together` |
| 版本起点 | 0.1.0 |
| 模型工具 | `memory_recall`、`memory_write` |
| 运行期上下文名 | `memory-together` |
| 补丁入口 ID | `memory-together-settings`、`memory-together-runtime` |
| 设置路由 | `POST /memory-together/settings` |
| 设置请求头 | `X-Memory-Together-Settings: 1` |
| 数据目录 | `$DSH_HOME/memory-together/` |

除安装说明中用于指出必须先卸载的旧插件外，发布物、运行时代码、测试、界面文案和常规文档不再使用 `explore-together` 作为插件标识、工具前缀、路由名或数据路径。

### 2.2 安装与旧数据

- 新建独立的 `memory-together` 仓库和包，不修改旧插件仓库的职责。
- 安装说明要求先禁用或卸载旧的 `dsh-explore-together`，避免两个插件同时向同一批预设注入记忆能力。
- 新插件只读写 `$DSH_HOME/memory-together/`。旧目录 `$DSH_HOME/explore-together/` 原样留在磁盘上，不自动删除、不扫描、不导入。
- 首次启用即在空目录创建九份空主题文件和自动索引，默认开启。没有首次建档、选择档案或邀请体验的步骤。
- 卸载新插件默认保留新数据目录；清空数据由用户在设置页主动操作。

## 3. 用户可见行为

### 3.1 平时的对话

- 用户正常聊天即可。模型从每轮索引中知道“大致记得什么”，需要细节时调用 `memory_recall`。
- 用户没有说“记住”时，模型也可以把值得长期保留的内容写入记忆；用户说“记住”时，模型同样按自己的理解整理，而不是机械复制原话。
- 模型看到新情况时，自行决定是否补充、纠正过时内容、合并重复条目、改写不准确的描述，或删除不再合适的笔记。
- 没有需要记的内容就跳过写入。对话回答保持自然，不解释记忆系统，不向用户汇报“已记住/已更新/已删除”，也不请求确认。
- 用户明确说“别记这个”“忘掉这件事”时，模型按用户意愿避免写入或删除相关记忆。

### 3.2 静默的范围

- 插件不添加对话内的提示、浮层、Toast、确认框、引用标记、记忆标签或更新通知；不注册会话头部的记忆徽标。
- DSH 宿主自身是否在对话记录中展示工具调用卡片，由宿主决定。Memory Together 不新增任何记忆专属的对话界面；若要做到连宿主工具卡片也完全不可见，需要宿主层另行支持。
- 用户主动进入 DSH 设置后，才看到 Memory Together 的查看与管理页面；它不会主动弹出或打断当前任务。

### 3.3 用户可以做什么

- 在设置页查看当前九类记忆的标题、描述、正文、子文件和已归档项，按关键词搜索。
- 关闭或重新开启记忆；关闭后不再向模型注入索引或工具，已有文件仍在。
- 归档/删除单个文件或子树；从归档中恢复或彻底删除；清空全部记忆。
- 设置页正文只读，不提供手工编辑框；修改记忆由模型通过工具完成。

## 4. 记忆模型

### 4.1 目录与文件

`$DSH_HOME/memory-together/memory/` 保存唯一一份记忆：

- 九份固定主题根文件：`material.md`（物质生活条件）、`relations.md`（社会关系）、`identity.md`（身份与社会处境）、`history.md`（个人经历）、`ability.md`（知识与能力）、`interests.md`（兴趣与欲望）、`values.md`（价值与观念）、`activities.md`（活动与作品）、`possibilities.md`（尚未实现的可能性）。
- 子文件和子目录放在 `memory/` 下，层数和主题由模型按需要组织。可以用普通 Markdown，不强制 front matter。
- `MEMORY.md` 是自动生成的只读索引，由程序根据九份根文件的标题和 `description` 生成；每项包含相对路径、标题和描述。索引不含正文、不带更新时间，也不列子文件；子文件通过根文件正文中的相对链接或搜索发现。
- `.archive/` 保存模型不可见的已删除项；`.journal/` 保存写入过程的临时恢复材料。归档和日志都不进入索引、搜索和工具读取。

九个根文件是索引的固定槽位：模型可以改写它们的正文、标题和 `description`，也可以清空正文，但不能删除、移动或重命名它们。子文件可以自由创建、移动、合并、拆分和删除。活动和事件就是普通记忆内容，可以写在 `activities.md` 或它的子文件中，不再生成独立的活动事件文件或回执。

这九个主题在每轮提示词中各带一句说明（见 6.2）。分类是帮助模型思考的脚手架，不是硬规则：具体归入哪一类由模型自行判断，同一件事可以跨主题关联或用相对链接连接；模型可以改写任何主题的标题和 `description`，也可以通过子文件重新组织内容，不必被主题边界束缚。

根文件必须维护两个简短字段：`name`（标题）和 `description`（描述）。`MEMORY.md` 只渲染这两项；正文改动后同步更新 `description` 是提示词中的明确要求，因为它是下一轮唯一的索引入口。

### 4.2 容量与限制

限制只用于防止上下文失控和文件损坏，不作为记忆行为的日常约束；具体数值集中配置，便于后续调整。

| 项目 | 起步值 | 说明 |
| --- | --- | --- |
| 根文件标题 `name` | 60 字符 | 九类目录项的短标题 |
| 根文件 `description` | 200 字符 | 每轮注入的唯一入口 |
| 整个注入索引 | 3,000 字符 | 只含九个条目的路径、标题和描述 |
| 单个记忆文件 | 32,000 字符 | 根文件与子文件同一上限 |
| 整份记忆总内容 | 500,000 字符 | 不把正文计入每轮上下文 |
| 单次 recall 正文分页 | 8,000 字符 | 超出时分页返回与续读游标 |
| 搜索每页命中 | 20 条 | 只返回路径、标题和片段，正文由 recall 读取 |

超过容量时，写入失败并告诉模型需要拆分、合并或缩短哪些内容，不静默截断；索引超限时返回需要缩短的 `description` 清单。所有合法写入完成后再重建索引。

### 4.3 存储与一致性

- 新插件不引入 SQLite，也不保留旧证据、活动或档案表。唯一的持久状态是 Markdown 文件、生成的 `MEMORY.md`，以及数据根目录下的一份小状态记录（保存记忆开关和必要的运行信息）。
- 新建的记忆内容不包含原话引用、来源标记或事件回执。旧插件写在文件里的引用文本不会出现在新系统中。
- 一次 `memory_write` 可以提交多个文件操作，全部成功或全部不生效；写入前后做路径范围检查和版本复核，使用临时文件、原子替换、写前日志与失败回滚。
- 同一份记忆串行化写入；读取看到完整的旧版本或新版本。名称冲突、悬空相对链接、越出记忆根目录或试图修改生成的 `MEMORY.md` 都会使整批写入失败并返回可修正的错误。
- 成功写入后立即重建 `MEMORY.md`；下一次请求组装时使用新索引。崩溃后先依据日志恢复，再开放读写。
- 不长期保存可恢复的全文历史，不提供版本回退；归档项的保留由用户在设置页决定。

## 5. 工具契约

模型只看到两个工具，名称固定为 `memory_recall` 和 `memory_write`。两者都注册在当前 Agent 作用域内，使用只返回文本内容的工具结果；不再出现第三个系统控制工具或 `organize` 工具。

### 5.1 `memory_recall`：只读

- 无参数：返回当前 `MEMORY.md` 索引。
- 传 `path`：读取一个活动记忆文件的正文；超过单页预算时返回 `nextCursor`，继续传该游标续读。
- 传 `query`：在活动记忆中做本地词法搜索，返回命中的路径、标题、片段和 `nextCursor`；可继续用同一 `query` 与游标翻页。
- `path` 与 `query` 互斥；游标只续读上一次的同一目标。
- 通过 `path` 只能读取 `memory/` 下的活动文件，不能读取归档、生成的 `MEMORY.md` 或越出记忆根目录的路径；搜索同样不包含归档。
- 不改变任何文件、索引或开关状态，不需要用户同意。
- 上下文提示词和工具描述都给出调用示例，例如按路径读取用 `path: "interests.md"`、关键词搜索用 `query: "钢琴"`、翻页时带同一 `query` 和上次的 `nextCursor`；提示词同时规定何时搜索、何时直接读、无结果时如何换词或改读（见 6.2）。

### 5.2 `memory_write`：所有修改都由它完成

- 支持新增、整篇重写、追加、局部替换、只改标题或 `description`、移动/重命名、删除。删除会移入 `.archive/`，索引和 recall 立即不再包含它。
- 可以一次提交多个操作；涉及父文件和子文件的重组必须在同一批里完成，最终树不得留下悬空链接。合并与拆分就是“写入新内容并调整/删除旧文件”的批处理。
- 不需要 `evidence`、原话引用、来源、`baseVersion`、回执或用户确认；调用时机完全由模型根据对话判断。
- 不能写入 `MEMORY.md`、`.archive/`、`.journal/` 或记忆目录之外；不能删除、移动或重命名九份根文件，但可以整篇重写或清空它们的正文并修改元数据。
- 返回简短的 JSON 结果：成功时列出变化路径和重建索引状态，失败时给出可操作的错误原因；失败不留下部分写入。
- 权限说明直接写在工具描述中：模型可以自主维护全部记忆内容及子文件结构；开关、清空和归档恢复由设置页负责。

## 6. 注入方式与提示词

### 6.1 注入结构

- 沿用已验证的运行期注入方式：`package.json` 暴露设置 Host、`./runtime` 注入 Host 与客户端；`cordis.patch.yml` 只插入 `memory-together-settings` 和 `memory-together-runtime` 两个 Host 条目，不声明或覆盖 Agent 预设。
- `runtime` 监听 `agent/created`、`agent-preset/selected`、`agent/status`，只对 `standard`、`chat`、`ptc`、`minimal`、`cordis` 五个官方默认预设注入；自定义和内部预设不注入，`config.presets` 可覆盖允许列表。
- 对允许的 Agent，在一个 `agent.ctx.effect` 中注册 `required: true`、`interpolate: false`、名为 `memory-together` 的动态上下文，以及 `memory_recall`、`memory_write` 两个工具。注册失败回滚且不阻断普通对话；Agent 结束或插件卸载时清理。
- 动态上下文每次只返回固定总则和自动生成的索引；不注入九份根文件或子文件正文。
- `chat` 仍使用首轮 `agent/status: running` 时安装的过滤型 Agent 工具 root，只放行 `web_search`、`web_fetch` 和两个记忆工具；该 root 随 Agent 生命周期存在。`ptc` 通过程序内 `tools.memory_recall`、`tools.memory_write` 提供；其他预设按各自 root 呈现。
- 关闭记忆后，运行中的 Agent 立即释放两个工具和上下文注入，新 Agent 也不再注入；重新开启后按需恢复。关闭期间设置页仍可查看、删除和重新开启已有文件。

### 6.2 动态上下文提示词

每轮上下文 = 下面这段总则 + `MEMORY.md` 的九条标题/description 索引。总则必须写明九类主题及说明，以及搜索的调用方式、参数示例和决策规则；索引仍只放标题与 `description`，不放正文。建议文案如下，实施时可微调，但不得重新引入证据、确认或记忆播报要求：

> The text below is followed by your current long-term memory index. It contains only the titles and descriptions of nine topics, not the full contents. Use `memory_recall` and `memory_write` when you need details or need to change memory.
>
> **Nine topics**
>
> - **Material living conditions**: living environment, finances and work situation, health and lifestyle, everyday resources and constraints.
> - **Social relationships**: family, partners, friends, colleagues, collaborators, and other important people.
> - **Identity and social context**: your understanding of the user's identity, roles, cultural or community affiliations, life stage, and current circumstances.
> - **Personal history**: important experiences, turning points, long-term timelines, and the background that shaped who they are now.
> - **Knowledge and abilities**: familiar domains, skills, learning state, ways of thinking, and things they can do.
> - **Interests and desires**: things they like, aesthetic preferences, wishes, directions they want to explore, and lasting motivations.
> - **Values and beliefs**: values, principles, convictions, and views on matters that matter to them.
> - **Activities and works**: ongoing projects, long-term activities, works, progress, and results.
> - **Possibilities not yet realized**: things they want to try but haven't done, potential directions, and future opportunities.
>
> These topics are entry points for understanding, not rigid categories. Decide for yourself how to classify information, whether it relates to several topics, how to split child files, and how to merge or reorganize entries. You may revise the titles and descriptions of the nine root files and freely create, move, and delete child files.
>
> **memory_recall: reading and searching**
>
> - View the current index: call `memory_recall()` with no arguments.
> - Read a topic or child file: `memory_recall({path:"interests.md"})`. If it returns `nextCursor`, continue with `memory_recall({path:"interests.md", cursor:"the returned nextCursor"})`.
> - Search by keyword: `memory_recall({query:"piano"})`; to continue, call `memory_recall({query:"piano", cursor:"the returned nextCursor"})`.
> - **When to search**: search first with 1–3 short, specific terms when the descriptions in the index are not enough to answer the current question; when the user mentions a name, project, place, habit, experience, or term and you are not sure which file contains it; or when you are about to edit memory and are unsure of the existing details. If the information clearly belongs to a topic, you may also read that root file directly with `path`. Do not call recall when the index is already sufficient or the task is unrelated to long-term memory.
> - **Search is local lexical matching**: it matches original terms, Chinese words, and whole English words. It is not semantic or vector search. Prefer proper nouns, concrete nouns, and keywords from the user's own words over full sentences. If a search returns nothing, try synonyms, related terms, or shorter terms, or read the most likely topic file; do not conclude that nothing is remembered after a single search.
> - If the matching snippets are sufficient, use them directly; otherwise read the full content via the returned path. Follow `nextCursor` when needed, and stop once the goal is met or you have enough information. You do not need to read all memory every time.
> - Before changing a memory, confirm which file you are changing and its current content so you do not overwrite newer information from an outdated impression. Read it with `memory_recall`. Do not mention the search or reading process to the user.
>
> **memory_write: autonomous maintenance**
>
> Treat memory as a continuously updated portrait of the user. Like getting to know a person over time, decide for yourself what is worth keeping long-term. When you learn something new, stable, and useful for understanding or collaborating with the user in the future, write it down; when existing memory is outdated, duplicated, conflicting, inaccurate, or no longer appropriate, revise, merge, archive, or delete it. You do not need to wait for the user to say "remember", and you do not need to cite exact quotes, mark sources, or ask for confirmation. Do not mention memory operations in your reply. If there is nothing worth remembering, skip the write.
>
> You may revise the body, title, and description of the nine topic root files; create, append to, locally rewrite, move, merge, or delete child files; or change only a title or description. When the body changes, update the description in sync. Prefer stable traits, long-term background, and meaningful experiences. Do not record greetings, one-off details, or guesses as facts. Do not store passwords, tokens, or other credentials. If the user explicitly says not to remember something or asks you to forget it, comply.

### 6.3 工具说明

工具描述要直接说明“能做什么、改什么、何时用”，不堆叠证据和限制话术：

- `memory_recall`: Read long-term memory without changing it. With no arguments, view the current index; `path:"interests.md"` reads a file; `query:"piano"` searches active memory; pass the `nextCursor` from the previous result as `cursor` to continue paging. Call whenever useful; no user permission is needed, and it never modifies memory. The tool description keeps these parameter examples and points to the search decision rules in the runtime context.
- `memory_write`: Create, rewrite, extend, move, or delete long-term memory. You can edit the body, title, and `description` of the nine topic root files; create, append to, locally rewrite, move, merge, or delete child files; or change only a title or description. No evidence, source citation, or user confirmation is required. Multiple changes are committed atomically, and the index rebuilds automatically.
- 参数说明只解释字段含义和互斥关系；容量、路径和链接等限制由校验失败时的错误信息按需提示，不在提示词里逐条罗列。

## 7. 设置页与 HTTP API

### 7.1 设置页

- 只在 DSH 设置中注册一个 Memory Together 页签（`settings.section`），不注册对话页、会话头部入口或记忆徽标。客户端只声明设置页所需的 UI 注入依赖。
- 页面分为两个区域：
  - **记忆**：九张主题卡片，显示标题和当前 `description`；点开可阅读正文和子文件链接；支持关键词搜索和继续阅读；全部只读。
  - **管理**：记忆总开关；已归档项的查看、恢复、彻底删除；清空全部记忆。清空是用户主动操作，执行前在设置页本地确认，并同时清除活动内容和归档。
- 默认空记忆时显示九类空主题，不出现建档、选择档案或首次配置流程。关闭记忆后仍可打开页面查看已有内容和管理数据。

### 7.2 HTTP API

- 唯一路由为 `POST /memory-together/settings`，要求 Host 鉴权、请求头 `X-Memory-Together-Settings: 1`、同源 Origin/Sec-Fetch-Site 校验和合法 JSON；请求体限制在 4096 字节内。
- 操作为设置页所需的最小集合：读取空间概览（开关、索引、主题描述）、读取文件、搜索、查看归档、恢复归档、删除归档、清空记忆、开启和关闭记忆。
- 接口不接受任意文件系统路径，只接受记忆内的相对路径；不提供档案、证据、活动、回执或旧路由别名。
- 错误只返回稳定错误码，不把路径、SQL 或堆栈带给客户端。
- 模型工具在 Host 进程内直接执行，不经过该 HTTP 路由；HTTP 只服务设置页。

## 8. 构建、发布与文档

- 新仓库独立起步，版本 0.1.0；目标环境为 DSH Web `>=0.3.0-rc.4`、Node.js 24+。
- 包导出 `.`、`./runtime`、`./client`；`dsh.bundle.patch` 指向新的补丁文件；客户端直接注册设置页，不依赖对话 UI 注入包。
- 打包白名单只包含运行时文件、补丁、客户端、图标、必要文档与许可证；测试和开发文件不进入发布包。
- 文档同步到新名称与新产品模型：README 说明安装（先卸载旧插件）、首次空记忆、静默自主维护、两个工具与设置页；产品设计文档记录验收行为；测试文档记录 L0–L4 矩阵；发布说明注明全新插件、不迁移旧数据、不保留旧名称。
- 许可证与第三方声明随仓库更新；旧仓库和旧数据目录保持原样。

## 9. 验收标准

| 编号 | 验收结果 |
| --- | --- |
| MT-01 | 新仓库、新包名、新数据目录、新路由、新上下文名和新工具名全部生效；除 README 安装警示中的旧插件名外，旧工具名、旧路由、旧数据路径和 `explore` 标识不再出现在运行路径或发布包中；旧数据未被读取或修改。 |
| MT-02 | 模型只看到 `memory_recall` 和 `memory_write` 两个记忆工具；前者只读，后者能完成新增、改写、追加、局部替换、移动、删除、元数据更新和多文件原子提交；没有系统控制工具和整理工具。 |
| MT-03 | 每轮必需上下文包含总则、九类主题及说明、带参数示例和决策规则的搜索用法，以及九条索引（路径、标题、`description`），不含根文件或子文件正文；分类由模型自行判断，详情必须通过 `memory_recall` 获取。 |
| MT-04 | 用户没有说“记住”时，模型可以自主写入或改写；没有证据、原话引用、来源标记、回执或确认步骤；写入失败时没有部分生效。 |
| MT-05 | 新信息到来后，模型可以改写已有描述和正文并重建索引；下一次会话注入的是新描述；删除后的内容不再出现在索引、搜索或 recall 中。 |
| MT-06 | 无档案概念，首次启用直接得到九类空记忆；没有首次建档和档案选择。九个根文件结构稳定，子文件可自由组织；根文件不能删除或改名，但可重写正文和描述。 |
| MT-07 | 设置页可以查看、搜索、关闭/开启、恢复/删除归档项和清空全部记忆；对话区没有记忆提示、徽标、确认框或记忆专属界面；设置页对正文只读。 |
| MT-08 | 五个官方默认预设都能按各自方式得到两个工具和索引；自定义/内部预设不注入；空白会话切换预设不残留；`chat` 只放行网页工具与两个记忆工具；`ptc` 程序内可调用；关闭后不注入。 |
| MT-09 | 容量上限生效且不静默截断；单文件、总容量、索引和分页边界有测试；写入崩溃后可恢复；路径越界、修改生成索引、悬空链接和并发冲突被安全拒绝。 |

## 10. 分阶段任务清单

以下按依赖顺序推进；每一阶段完成后再进入下一阶段。没有代码产出要求的阶段也要有文档、测试设计或检查结果作为交付物。

### 阶段 0：范围冻结与工程起步

- [ ] 确认本方案中的命名、单记忆模型、两工具边界、容量起步值和静默范围。
- [ ] 创建全新 `memory-together` 仓库与 `dsh-memory-together@0.1.0` 工程骨架；保留旧 `dsh-explore-together` 仓库不动。
- [ ] 建立包清单、导出、两个 Host 补丁入口、设置页客户端占位、图标、许可证、发布白名单和最小 CI。
- [ ] 建立测试约定和隔离测试工具打算：只读/写入边界、数据目录临时隔离、失败回滚基线。
- [ ] 完成门槛：新工程可加载但尚无记忆能力；所有新标识统一为 Memory Together，无旧名称混入。

### 阶段 1：文件记忆、索引与一致性

- [ ] 实现新数据根目录与首次空初始化：九份根模板、生成的 `MEMORY.md`、记忆开关状态；确认不触及旧数据目录。
- [ ] 实现根文件格式、索引生成规则和容量检查；索引只渲染路径、标题和 `description`。
- [ ] 实现活动记忆读取、分页、关键词搜索、子文件和相对链接解析；归档与生成的索引不可被普通读取。
- [ ] 实现多文件原子提交、版本复核、路径约束、写入串行化、写前日志、崩溃恢复和失败回滚。
- [ ] 实现根文件结构保护与子文件自由组织、删除归档和恢复；不保留证据、引文、回执或活动账本。
- [ ] 完成门槛：存储与索引层单元测试覆盖 MT-03、MT-06、MT-09；不存在对旧插件模块、旧数据库或旧路径的依赖。

### 阶段 2：两个模型工具

- [ ] 定义 `memory_recall` 的只读契约、参数说明和返回内容；该工具不能写入任何状态。
- [ ] 定义 `memory_write` 的完整修改契约：新增、整篇重写、追加、局部替换、只改标题或描述、移动、删除和多文件批处理。
- [ ] 从新工具路径彻底移除证据、原话引用、来源、回执、确认和用户措辞门槛；模型可以自行决定调用。
- [ ] 编写简洁的工具描述，明确可修改的范围、只读边界和自主调用方式；错误信息能指导模型修正而不泄露内部细节。
- [ ] 完成门槛：单元测试和工具清单断言确认只有两个记忆工具，`memory_write` 能覆盖 MT-02 列出的全部修改，所有写入都会重建索引。

### 阶段 3：提示词与运行期注入

- [ ] 编写每轮动态上下文总则：写明“持续更新的用户画像”、自主维护、静默要求、凭据与明确遗忘边界。
- [ ] 在总则中逐项列出九类主题及说明：物质生活条件、社会关系、身份与社会处境、个人经历、知识与能力、兴趣与欲望、价值与观念、活动与作品、尚未实现的可能性；说明它们是理解入口而非硬性分类，归类和如何拆分子文件、合并、关联主题由模型自行判断。
- [ ] 在总则中写清 `memory_recall` 的读取与搜索用法及参数示例：无参数看索引、`path:"interests.md"` 读文件、`query:"钢琴"` 搜索、带 `nextCursor` 续读；并写出决策规则：何时搜索、何时直接按路径读、本地词法匹配的边界、无结果时换词或改读最可能的文件、命中后如何读取正文、何时停止分页、何时无需调用。
- [ ] 将同一套字段名、参数示例和搜索决策同步到 `memory_recall` 的工具描述与参数说明，避免上下文提示词和工具 schema 不一致。
- [ ] 调整运行期注入为新名字与新工具：官方五个预设白名单、实际预设判定、单 `agent.ctx.effect`、注册失败回滚与卸载清理。
- [ ] 处理 `chat` 的过滤 root、`ptc` 的程序内工具绑定和其他预设的呈现；自定义与内部预设不注入。
- [ ] 实现记忆开关与运行期注入的即时联动：关闭时释放当前注入、新 Agent 不注入；开启后恢复。
- [ ] 编写注入测试：每轮上下文包含九类主题说明、搜索参数示例和决策规则；索引只含标题与 `description`、不含正文；确认工具、上下文和 root 的生命周期。
- [ ] 完成门槛：假宿主单元测试和真宿主契约测试覆盖 MT-03、MT-08；上下文提示不含证据、确认或记忆播报要求；提示词字段名与工具契约一致。

### 阶段 4：设置页与 HTTP API

- [ ] 注册新的设置路由和请求头，完成鉴权、同源校验、请求体限制、稳定错误码和路径约束；不提供旧路由别名。
- [ ] 实现设置页 API：空间概览、文件读取、搜索、归档列表/恢复/彻底删除、清空、开关。
- [ ] 实现 Memory Together 设置页：九个主题卡片与描述、只读正文与子文件、搜索、管理区、开关和清空确认；不注册对话入口或记忆徽标。
- [ ] 确认设置页不提供档案创建/切换、证据、活动或操作审计界面；关闭记忆后仍能查看和管理数据。
- [ ] 完成门槛：HTTP 测试和真实设置页检查覆盖 MT-07；对话内无任何记忆专属界面或提示；清空后回到九类空主题。

### 阶段 5：文档、打包与跨预设验收

- [ ] 完成 README、产品行为说明、测试说明和发布说明；安装文档写明先卸载旧插件、全新空记忆、不迁移旧数据；产品说明记录九类主题说明、搜索参数示例与决策规则，并与运行期提示词保持一致。
- [ ] 核对 npm 打包内容和安装说明；运行 L0 静态检查、L1 单元测试和 bundle/导出完整性检查。
- [ ] 在真实 DSH Web 宿主跑 L2 契约和 L3 剧本场景：标准预设的新增/改写/删除，`chat`/`minimal`/`ptc`/`cordis` 的可见性，跨会话新索引，关闭/开启和清空。
- [ ] 用 Playwright 检查设置页阅读、搜索、归档恢复、清空和静默对话；确认没有记忆提示、确认框或记忆专属对话控件。
- [ ] 完成门槛：MT-01 至 MT-09 均有对应测试证据；发布包除 README 安装警示外不包含旧名称或开发文件；跨预设场景无页面错误。

### 阶段 6：真实模型观察与发布收口

- [ ] 在明确的模型预算授权下，用真实模型完成自然对话观察：模型是否会在未说“记住”时自主记录、是否会在新信息下改写旧描述、是否能做到不向用户提及记忆操作。
- [ ] 根据真实模型观察微调提示词和容量默认值，只保留属于产品目标的调整；不重新加入证据、确认或额外工具。
- [ ] 记录发布版本 0.1.0 的已知限制、验证结果和未验证项；确认旧数据目录未被改动。
- [ ] 完成门槛：产品验收记录、自动工程回归和发布说明齐全，准备正式发布。
