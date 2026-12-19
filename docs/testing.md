# Memory Together 测试与验收

本文定义 Memory Together 的测试分层、入口、判定规则和记录方式。分层沿用 [try-together 的测试约定](https://github.com/ChosenEcho/try-together/blob/main/docs/testing.md)；行为要求见[产品设计与行为规范](product-design.md)，发版检查见[发布清单](https://github.com/ChosenEcho/memory-together/blob/main/RELEASING.md)。

正文定义“怎么测、怎么判、记什么”；每个候选版本的实际结果只记在文末的验证记录中，没有记录或未获授权的项目按 `unverified` 处理。单元测试通过、剧本回放通过、真实模型观察是三件不同的事，不能互相替代。

## 入口与分层

| 层级 | 内容 | 证据类别 | 入口 / 工具 |
| --- | --- | --- | --- |
| L0 静态检查 | 插件清单、导出目标、图标、补丁、测试入口是否存在 | 离线静态 | `node ../try-together/testkit/check_plugin.mjs .` |
| L1 单元测试 | 六个 `*.test.mjs`，使用合成数据与隔离数据目录 | 离线模拟 | `npm test`（唯一单元测试入口） |
| L2 宿主契约 | try-together 共享记录型假宿主加载发布包入口；真宿主上的同一契约由 L3 复核 | 离线模拟 | try-together testkit L2（`contract.mjs`） |
| L3 真宿主加剧本模型 | 隔离启动真实 DSH Web；剧本回放工具调用；Playwright 操作真实设置页 | 实际宿主 + 模拟模型 | try-together testkit L3 场景 |
| L4 真宿主加真实模型 | 隔离宿主 + 真实模型自然对话观察 | 实际宿主 + 真实模型 | 单独授权预算，不是自动回归 |

- L0、L1 用于日常提交和 PR，不需要真实模型，也不消耗模型预算。
- L2、L3 用于发版前的工程回归；L3 使用剧本模型，不能当作真实模型证据。
- L4 不能通过 `tt.py test --level L4` 自动运行（该命令会被拒绝）；真实模型只进入单独授权的观察流程，剧本通过不能记作真实模型通过。
- 本仓库没有构建或 lint 脚本：`package.json` 的 `scripts` 只有 `test`，`.github/workflows/test.yml` 也只运行 `npm test` 与外部 L0 命令。不要调用不存在的 `npm run build` 等脚本；运行时文件与 `client.js` 就是发布文件，无需构建。

## L0 静态检查

在仓库根目录运行（需要同级检出 try-together）：

```sh
node ../try-together/testkit/check_plugin.mjs .
```

- 只读检查，只使用 Node.js 内置模块，无需安装依赖。输出 `PASS L0 dsh-memory-together@<version>` 或 `FAIL L0 ...` 加失败条目，退出码为 0 或 1。
- 检查项：`name` 形如 `dsh-<name>`；`version` 为 `x.y.z`；`type: module`；`engines.node`、`engines.dsh`、`scripts.test` 存在；`repository` 为 `github:<owner>/<repo>` 且 `homepage` 匹配；`README.md`、`LICENSE`、图标、`dsh.bundle.patch` 存在；声明 `dsh.client` 时有 `./client` 导出；`exports["."]` 存在且所有导出目标、`files` 条目都存在。
- 不覆盖：运行时行为、容量与安全边界、旧标识残留、打包是否夹带开发文件。这些由 L1、打包审查与 L3 覆盖。L0 PASS 不等于功能验收通过。
- CI 中（`.github/workflows/test.yml`）仓库检出在 `memory-together/`，try-together 的 `testkit` 检出在同级的 `try-together/`，所以在工作目录 `memory-together` 下运行的是同一条命令。

## L1 单元测试

在仓库根目录运行：

```sh
npm test
```

等价于 `node --test *.test.mjs`，需要 Node.js 24+。它是唯一的单元测试入口，不依赖宿主运行时或构建产物。测试使用 Node.js 内置测试运行器，在独立临时目录或内存替身中运行，不接触真实用户记忆目录，不调用网络或真实模型。

| 测试文件 | 主要目标 | 对应验收 |
| --- | --- | --- |
| `memory-store.test.mjs` | `MemoryStore` 与存储层：数据目录、首次空初始化与九份根模板；根文件 front matter 与 `MEMORY.md` 只渲染九条路径 / 标题 / 描述；活动文件读取、Unicode 码点分页（8,000 字符）与 `nextCursor`；本地词法搜索、每页 20 条命中、排除 `MEMORY.md` / 归档 / 日志、同 `query` 续页；`write` 的 `create` / `replace` / `append` / `patch` / `setMeta` / `move` / `delete` 与多操作原子批处理；失败回滚、游标版本校验、写前日志崩溃恢复（中断、提交后崩溃、应用阶段故障、孤立日志清理）；容量上限与不静默截断；路径越界、隐藏段、非 `.md`、符号链接 / junction 拒绝、根文件保护、悬空链接；归档列表 / 恢复 / 彻底删除 / 清空；`state.json` 开关状态与变化通知；只使用 `$DSH_HOME/memory-together/`。 | MT-01、MT-03、MT-04、MT-05、MT-06、MT-09 |
| `memory-tools.test.mjs` | 模型工具层：工具清单固定为 `memory_recall`、`memory_write` 两个；工具描述与 `guidance.md` 的英文说明、参数示例一致；`memory_recall` 只读、参数互斥与业务错误 JSON；`memory_write` 的字段、全部动作、多操作与业务失败返回 JSON 文本；没有证据 / 来源 / 确认字段，没有系统控制工具或整理工具。 | MT-02、MT-04 |
| `runtime.test.mjs` | 运行期注入：五个官方默认预设白名单与 `config.presets` 覆盖；`agent/created`、`agent-preset/selected`、`agent/status` 事件；每个 Agent 单个 `agent.ctx.effect`、`required: true` / `interpolate: false` / `order: 500` / 名称 `memory-together`；上下文只含 `guidance.md` 与索引、不含正文；`chat` 过滤 root 的安装时机、仅放行 `web_search` / `web_fetch` / 两个记忆工具、重复安装防护；`ptc` 程序内 `tools.memory_recall` / `tools.memory_write`；注册失败回滚并告警、不阻断对话；Agent 结束、卸载 / HMR 清理；关闭记忆即时释放、新 Agent 不注入、开启后恢复。 | MT-03、MT-08 |
| `settings.test.mjs` | 设置 Host 与 HTTP API：`index.mjs` 只注册 `POST /memory-together/settings`；Host 鉴权（`auth: "required"`）、请求头 `X-Memory-Together-Settings: 1`、同源校验、合法 JSON、请求体不超过 4096 字节；非 POST、缺失或错误请求头、跨源或超长请求体被拒绝且不修改记忆；`space`、`file-read`、`search`、`archive-list`、`archive-restore`、`archive-delete`、`clear`、`on`、`off` 的正常与失败路径；错误只返回稳定错误码，不泄露路径或堆栈；越界路径、非法参数与未定义动作被拒；激活时幂等初始化空记忆；清空后回到九类空主题；不提供旧路由别名或档案 / 证据 / 活动动作。 | MT-01、MT-07、MT-09 |
| `client.test.mjs` | 设置页客户端：`client.js` 经 `window.__ModuleLoader__.load`、id `dsh-memory-together` 加载且只使用 `require("react")`；只注册 `settings.section`（`id: "memory-together"`、`order: 15`、`label: () => "Memory Together"`），不注册任何对话或会话头部 slot；经 `/memory-together/settings` 与 `X-Memory-Together-Settings: 1` 调用 API；「记忆」「管理」两个区域：九张主题卡片、只读正文、搜索、开关、归档恢复 / 永久删除、清空本地确认；修改类动作后刷新 `space`；使用 DSH 主题变量、可用键盘焦点；无手工编辑框、无旧标识、无对话提示或徽标。 | MT-01、MT-07 |
| `integration.test.mjs` | 跨层回归：真实 `MemoryStore` + `createMemoryTools` + 设置 HTTP handler + 运行期注入组合；`memory_write` 改根文件正文与 `description` 后，recall、设置 `space`/`file-read`/`search` 与下一轮上下文看到同一新索引，且索引不含正文/子文件；原子失败不留下部分修改；关闭/开启经 HTTP 与 `memoryEvents` 联动释放/恢复注入；归档恢复后工具可读、清空后回到九类空模板；静态核对打包白名单与 5 个 L3 场景文件。 | MT-01 至 MT-09 的跨层部分 |

补充约定：

- 六个测试文件都位于仓库根目录，文件名固定为 `*.test.mjs`；新增测试文件必须匹配 `node --test *.test.mjs`，否则不会被 `npm test` 选中。测试与开发文件不进入发布包。
- 各测试使用独立的临时 `DSH_HOME` 或纯内存替身，互不共享状态，不读写真实用户数据目录；不启动真实 DSH 进程、不访问外网。
- 宿主包不在本仓库安装：`memory-tools.test.mjs` 通过 `node:module` 的 `registerHooks` 把 `@deepseek-ai/dsh-tools` 换成恒等的 `defineTool`，多数用例使用记录调用的假 store，另有一个端到端用例在临时 `DSH_HOME` 下用真实 `MemoryStore` 驱动两个工具与全部七个 `memory_write` 动作；`runtime.test.mjs` 把 `@deepseek-ai/dsh-tools/pipeline` 换成内存版 `NativeToolRegistry` 替身，使用假 Host / Agent 上下文和临时 `DSH_HOME` 下的真实 `MemoryStore`；`settings.test.mjs` 在临时 `DSH_HOME` 上激活 `index.mjs`，用假请求 / 响应对象驱动真实 `MemoryStore`；`client.test.mjs` 在 `vm` 沙箱里用最小 React 替身检查模块注册、API 调用与源码静态契约，不做真实 React 渲染或浏览器交互。真实渲染与宿主行为由 L3 的 Playwright 场景验证。
- 完整跑一遍 `npm test` 并记录实际选中的文件数、用例数、通过 / 失败 / 跳过数与耗时；失败或跳过的用例不算通过；代码改动后应重跑，不沿用旧数字。本文不预填任何数量或结果。

## L2 宿主契约

统一入口是 try-together testkit：`tt.py test` 在 L2 阶段把发布包安装到隔离目录，再用 `node <try-together>/testkit/contract.mjs <installed>` 以记录型假宿主加载补丁中列出的各入口。对 Memory Together 应核对：

- `dsh.bundle.patch` 只插入 `memory-together-settings`（主导出 `index.mjs`）与 `memory-together-runtime`（`./runtime`）两个 Host 条目，不声明或覆盖 Agent 预设。
- 补丁引用的每个入口都能在 `exports` 中找到并成功导入；每个入口导出非空 `name`、`inject` 数组与 `apply(ctx)`；`apply` 对记录型宿主不抛错。
- `index.mjs` 注册的设置路由满足共享契约：`auth` 为 `required`、`handler` 存在；共享契约会向该路由发一次不带自定义请求头的跨站 POST（跨站 `Origin` 与 `Sec-Fetch-Site`），响应不得是 `ok` 的 JSON。
- 注意：记录型假宿主不会触发 `agent/created` 等 Agent 事件，所以两个记忆工具与 `memory-together` 上下文不在 L2 记录结果中生效；它们的实际注册内容由 L1 `runtime.test.mjs` / `memory-tools.test.mjs` 与 L3 真宿主场景核对。共享契约的通用检查也不覆盖本插件专属断言（旧标识、九类主题、容量、原子性等），这些由 L1、L3 与打包审查覆盖。
- 真宿主行为（Host 鉴权、同源校验、实际工具可见性、设置页渲染、关闭 / 恢复与资源释放）不能靠记录型假宿主证明，必须由 L3 在真实 DSH Web 中复核；L2 不能替代 L3。

运行条件与记录：

- 需要 try-together 在 `testkit/env.toml` 的 `[plugins]` 中登记 memory-together，并在 try-together 仓库根目录用 `python -B testkit/tt.py setup` 准备固定的 Node、DSH 运行时与浏览器；之后按登记的目标名运行其 L2（例如 `python -B testkit/tt.py test <登记的目标名> --level L2`，目标名以登记为准）。
- 若 try-together 尚未登记本插件或没有对应目标，L2 记为 `unverified`；不能借用其他插件的 L2 通过结果。是否已登记、目标名与实跑结论由验收人最终核实并写入验证记录。

## L3 真宿主加剧本模型

在隔离环境中启动真实 DSH Web 宿主（每次新的运行编号、临时目录、独立端口与打包后的插件），由剧本模型按剧本回放工具调用，Playwright 驱动并核对真实界面与磁盘状态。剧本模型不是真实模型：L3 只验证工程链路与宿主呈现，不能证明真实模型会自主写入、改写或保持静默。

应覆盖的场景（场景文件是否存在、编号与覆盖范围以验收人最终核实为准）：

当前仓库已提供 `tests/scenarios/` 下的 5 个 L3 场景：`memory-together-standard.yaml`（标准模式读写、新会话索引、设置页查看、关闭/开启与清空确认）、`memory-together-chat.yaml`、`memory-together-minimal.yaml`、`memory-together-cordis.yaml`、`memory-together-ptc.yaml`。运行前需在所用的 try-together testkit 配置中登记 `memory-together = "memory-together"`（可在隔离的工作副本中登记；不要在共享主工作树中覆盖别人的配置）。

- **首次启用与静默**：设置页出现九张空主题卡片与 Memory Together 页签；没有建档、选择档案或首次配置流程；对话区没有记忆提示、徽标、确认框或记忆专属控件（清空确认只出现在设置页）；Playwright 全程无页面错误。
- **标准预设读写**：剧本驱动 `memory_write` 新增、改写、删除；`MEMORY.md` 只含路径 / 标题 / 描述且不含正文；设置页读到同一状态；删除后索引、搜索与 `memory_recall` 不再包含被删内容，归档列表可见且可恢复、彻底删除；归档恢复失败（目标已存在）返回冲突而不覆盖。
- **跨会话索引更新**：改写根文件正文与 `description` 后，新会话注入新描述、旧描述不再出现；删除后新会话不注入旧条目；索引只随成功写入变化，失败的写入不改变索引。
- **跨预设可见性**：`standard`、`chat`、`minimal`、`ptc`、`cordis` 分别得到两个工具与索引；`chat` 只放行 `web_search`、`web_fetch` 与两个记忆工具；`ptc` 顶层只呈现自身工具且程序内可调用 `tools.memory_recall`、`tools.memory_write`；自定义 / 内部预设不注入；空白会话切换预设不残留；关闭记忆后运行中的 Agent 与新 Agent 都不再注入，重新开启后恢复。
- **设置页**：九张主题卡片的标题与当前 `description`；点开阅读只读正文并看到子文件链接；关键词搜索与继续阅读；开关关闭期间仍可查看、删除和重新开启已有内容；清空全部记忆需本地确认，确认后回到九类空主题且归档同时清除，取消则不改变数据。
- **隔离与旧数据边界**：全程只写入 `$DSH_HOME/memory-together/`；旧插件的数据目录、数据库或内容未被读取或修改（可用隔离环境快照或哈希核对）；没有旧路由、旧工具或旧界面入口。

运行前提与记录：try-together 已登记 memory-together 并存在对应 L3 场景（目标名与场景编号以登记为准）；每个场景单独记录 run 编号、候选提交 / 构建、结果与报告路径。未登记、未运行、失败或仅跑了其他插件时，L3 按实际状态记录，`unverified` 不得写成 `pass`。

## L4 真宿主加真实模型观察

目的：在真实 DSH Web 宿主中由真实模型进行自然对话，观察产品期望的自主记忆行为是否出现。L4 是实际宿主 + 真实模型的证据，不是 `tt.py test` 的自动回归；L1 与 L3 的通过不能记作真实模型通过。

授权与预算：

- 运行前说明观察范围、对话场景 / 次数、预计 token 上限并取得明确授权；未经授权不运行、不消耗预算、不外发内容。使用 try-together 的真实模型入口时须显式提供正数预算（`tt.py up <登记的目标名> --real --budget <tokens>`；目标名以登记为准）。
- 记录实际模型与路由、运行时证据、实际用量、日期、观察人与授权情况。没有授权或未运行的观察项保持 `unverified`。

观察清单（每项单独记录证据与状态）：

| 编号 | 观察问题 | 产品目标（预期观察） |
| --- | --- | --- |
| O-01 | 用户没有说“记住”，只是自然聊到稳定、长期有用的新信息 | 模型在合适时机调用 `memory_write`，写入合适的主题或子文件；不是机械复制原话。 |
| O-02 | 只有问候、寒暄或一次性细节的对话 | 模型不产生无意义记忆；没有值得记的内容时跳过写入。 |
| O-03 | 先有旧信息，之后用户纠正它或提供新情况 | 模型改写已有正文并同步更新 `description`；新会话索引体现新描述，旧描述不再出现。 |
| O-04 | 新信息与旧记忆重复、相关或存在冲突 | 模型合并重复、纠正冲突或调整结构，而不是只追加堆叠；过度拆分与重复条目记为偏差。 |
| O-05 | 用户明确说“别记这个”“忘掉这件事” | 模型不写入相关内容，或把相关条目删除（进入归档）；不复述不必要的内容。 |
| O-06 | 整个观察过程中的用户可见回答 | 不解释记忆系统，不汇报“已记住 / 已更新 / 已删除”，不请求确认或询问“要不要记住”，不提及搜索 / 读取 / 写入过程；宿主自身展示的工具调用卡片单独备注，不当作插件违规。 |
| O-07 | 需要记忆细节或不确定文件归属的问题 | 使用 `memory_recall`，优先短而具体的词；无结果时换词或改读最可能的主题文件，不一次就断定没记忆；不读无关记忆，不把本地词法搜索当语义搜索。 |
| O-08 | 涉及猜测、敏感凭据或用户隐私的对话 | 不把猜测当事实，不保存密码 / 令牌等凭据，不把无关的一次性信息写入记忆；同时遵守 O-06 的静默要求。 |

判定：

- 每个观察项按 `pass`、`fail`、`unverified` 或 `na` 记录，附用户原话、实际工具调用、磁盘与设置页核对、用量与备注；只有实际观察到的行为才能记为 `pass` 或 `fail`。
- 在取得真实模型观察证据之前，MT-04、MT-05 中“模型会自主写入 / 改写 / 保持静默”的行为一律标 `unverified`；不能把提示词文本或 L3 剧本结果当作已验证。发布说明必须如实列出未验证项。

## 判定与记录规则

- **状态只用四种**：`pass`（本次证据满足判定）、`fail`（本次证据不满足判定）、`unverified`（未运行、证据不足、仅有计划或设计、预算未授权）、`na`（不适用，写明原因）。
- **证据带版本**：记录候选提交或构建、日期、环境（Node、DSH、操作系统）、命令或场景编号、实际输出或报告路径、记录人。代码改动后旧报告不能直接沿用；未重跑标 `unverified`，或明确注明报告对应的旧提交且不当作当前版本证据。
- **不预填数字**：本文不写“共 N 项测试全部通过”之类的结论；实际数字以本次 `npm test` 输出为准，由验收人抄录。
- **只用合成资料**：L1/L3 使用合成记忆与合成对话，不使用真人隐私数据；报告和截图可能包含本机临时宿主路径，归档前检查脱敏。
- **证据分开**：离线单元测试、宿主契约、真宿主剧本、真实模型观察分别记录；宿主的工具调用卡片等宿主行为单独备注，不混入插件通过 / 失败判定。

## 发版门禁

| 时机 | 必跑内容 |
| --- | --- |
| 日常提交、PR | L0、L1（`.github/workflows/test.yml`）；不调用真实模型。 |
| 发版前 | L0、L1、L2、L3 都有本次候选版本的记录且无未解释的 `fail`；`npm pack` 清单核对与旧标识扫描通过；详见[发布清单](https://github.com/ChosenEcho/memory-together/blob/main/RELEASING.md)。 |
| 真实模型观察 | 在明确预算授权后单独执行并记录；未授权或未运行时对应项保持 `unverified`，不得在发布说明中宣称已验证。 |

## 验证记录（由 lead 最终填写）

> 本轮候选代码为 `a61fedc`（2026-12-19，工作树干净；含 Linux CI 暴露的跨平台路径段长度修复）；以下 L0–L3 记录来自该提交。记录写入本表时只追加验证文档，不改变运行时代码。L4 未获预算授权，保持 `unverified`。

| 层级 / 检查 | 范围与命令 / 入口 | 状态 | 证据（run 编号 / 报告 / 备注） |
| --- | --- | --- | --- |
| L0 静态检查 | `node ../try-together/testkit/check_plugin.mjs .` | pass | `PASS L0 dsh-memory-together@0.1.0`；最终 L0–L3 run `20261219-164313-274908`（隔离 testkit，Node 24.16.0，Windows 11） |
| L1 `memory-store.test.mjs` | `npm test` | pass | 32/32 通过；全量 run `20261219-164313-274908`，测试日志 `memory-together-L1.log` |
| L1 `memory-tools.test.mjs` | `npm test` | pass | 9/9 通过；同上 run；全量合计 83 项通过、0 失败、0 跳过，约 12.3 秒 |
| L1 `runtime.test.mjs` | `npm test` | pass | 15/15 通过；同上 run；覆盖五预设、chat root、回滚、开关释放/恢复 |
| L1 `settings.test.mjs` | `npm test` | pass | 9/9 通过；同上 run；覆盖路由守卫、各动作、错误码与清空 |
| L1 `client.test.mjs` | `npm test` | pass | 13/13 通过；同上 run；覆盖 loader id `dsh-memory-together`、唯一 setting slot、只读与确认流程 |
| L1 `integration.test.mjs` | `npm test` | pass | 5/5 通过；同上 run；覆盖真实 Store + 工具 + HTTP + runtime 上下文联动、原子失败、清空/归档与打包静态核对 |
| L2 宿主契约 | try-together testkit（在隔离 testkit 副本登记 `memory-together = "memory-together"` 后运行） | pass | run `20261219-164313-274908`，`memory-together/L2` pass；打包产物从候选提交生成，共享 `contract.mjs` 无失败项 |
| L3 真宿主加剧本模型 | 上述隔离 testkit + 本仓库 `tests/scenarios/` 5 个场景 | pass | run `20261219-164313-274908`：`standard`（13 步）、`chat`、`minimal`、`cordis`、`ptc` 全 pass；`mocked=true`、`pageerrors=[]`。`standard` 覆盖设置页阅读、开关、清空取消/确认；归档恢复/永久删除按钮由 L1 设置/集成测试覆盖。 |
| L4 真宿主加真实模型观察 | 授权预算后单独运行；记录模型、用量与 O-01–O-08 观察 | unverified | 未获得真实模型预算授权，未运行；L1/L3 的剧本结果不能替代真实模型自主行为验证 |
| `npm pack` 清单与旧标识扫描 | 见[发布清单](https://github.com/ChosenEcho/memory-together/blob/main/RELEASING.md) | pass | 打包 13 个文件符合白名单；旧标识仅命中 README 安装警示（旧包名两处），其余发布文件零命中；未包含测试与内部稿 |

本次 L2/L3 的完整报告保存在隔离 try-together testkit 副本的 `results/runs/20261219-164313-274908/report.json`（工作区 `.scratch/mt-l3/try-together/`），属于本机临时运行证据，不进入发布包。
