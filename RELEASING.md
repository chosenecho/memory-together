# Memory Together 发布清单

适用于 `memory-together` 仓库与 npm 包 `dsh-memory-together`，当前起点 `0.1.0`。测试分层与判定见[测试与验收](docs/testing.md)，行为要求见[产品设计与行为规范](docs/product-design.md)。本文是发版前检查表，不代表任何一项已经通过；每个候选版本的实际结果由 lead 在最终核实时写入 `docs/testing.md` 的验证记录，并在发布说明中汇总。

## 包与环境基线

| 项目 | 0.1.0 基线 |
| --- | --- |
| 仓库 | `memory-together`（全新仓库，不沿用旧插件仓库） |
| npm 包 | `dsh-memory-together@0.1.0`，MIT，版权人 ChosenEcho |
| 运行环境 | DeepSeek Harness Web `>=0.3.0-rc.4`，Node.js `>=24`（以 `package.json` 的 `engines` 为准） |
| 包导出 | `.` → `index.mjs`；`./runtime` → `runtime.mjs`；`./client` → `client.js`；`./package.json` |
| 补丁入口 | `dsh.bundle.patch` → `cordis.patch.yml`，只插入 `memory-together-settings` 与 `memory-together-runtime` 两个 Host 条目，不声明或覆盖 Agent 预设 |
| 客户端 | `dsh.client`：`platform: "web"`、`immediately: true`、只声明设置页 UI 注入依赖；只注册设置页签，不注册对话入口或会话头部徽标 |
| 模型工具 | `memory_recall`（只读）与 `memory_write`（全部修改），没有第三个记忆工具 |
| 数据目录 | `$DSH_HOME/memory-together/`（`$DSH_HOME` 默认 `~/.dsh`） |

## 发版前检查

1. **冻结候选版本。** 确认要发布的提交、`package.json` 的 `name`（`dsh-memory-together`）、`version`（`0.1.0`）、`engines`、`exports`、`files`、`dsh.bundle.patch`、`dsh.client` 与 README 一致；工作区干净；`LICENSE` 与版权人核对。后续版本按 SemVer 递增，并同步 README 与本文中的版本引用。

2. **L1 单元测试。** 在仓库根目录运行 `npm test`。它是唯一单元测试入口（`node --test *.test.mjs`），应选中 `memory-store.test.mjs`、`memory-tools.test.mjs`、`runtime.test.mjs`、`settings.test.mjs`、`client.test.mjs`、`integration.test.mjs` 六个文件。记录实际选中的文件数、用例数、通过 / 失败 / 跳过与耗时；失败或跳过的用例不算通过。仓库没有构建脚本，不运行不存在的 `npm run build` 等命令。

3. **L0 静态检查。** 在仓库根目录运行 `node ../try-together/testkit/check_plugin.mjs .`（同级检出 try-together；CI 中由工作流检出其 `testkit`），期望输出 `PASS L0 dsh-memory-together@0.1.0`。L0 只检查清单、导出与文件存在性，不能代替行为测试和打包审查。

4. **L2 / L3 工程回归（发版前）。** 按[测试与验收](docs/testing.md)在 try-together 登记并运行本插件的 L2 宿主契约与 L3 真宿主加剧本模型场景，记录 run 编号、候选提交 / 构建和报告；未登记、未运行或未覆盖的项按 `unverified` 记录，不能借用其他插件的通过结果，也不能把剧本结果当作真实模型证据。

5. **`npm pack` 清单核对。** 运行 `npm pack --dry-run --json`（或 `npm pack --json` 后把 tarball 解包到临时目录），逐项对照白名单：

   - 必须包含：`package.json`、`README.md`、`LICENSE`、`icons/icon.png`、`cordis.patch.yml`、`index.mjs`、`runtime.mjs`、`memory-store.mjs`、`memory-tools.mjs`、`guidance.md`、`client.js`、`docs/product-design.md`、`docs/testing.md`。
   - 不应包含：`docs/implementation-plan.md`、`docs/architecture-contract.md`（内部开发稿）、`RELEASING.md`、`tests/`、`*.test.mjs`、`.github/`、`node_modules/`、`*.log`、本地缓存、凭证或真实用户数据。
   - `files` 必须只列对外文档（`docs/product-design.md`、`docs/testing.md`），不能把整个 `docs` 目录列入，否则内部稿会被打包。清单里出现白名单之外的文件即阻断发版。

6. **旧标识扫描。** 对解包后的 `package/` 内容（二进制图标除外）扫描旧标识：旧插件的工具名前缀、旧路由与请求头、旧运行期上下文名、旧数据目录名、旧界面称谓、旧档案 / 证据 / 活动模型等均应零命中。旧插件名只允许出现在 `README.md` 安装说明中（`dsh-explore-together`）；`README.md` 不得出现旧工具名、旧路由、旧数据路径或旧上下文标识。注意按旧标识模式扫描，不要只把旧插件名中的英文单词当作普通子串匹配：`guidance.md` 的主题说明里含有正常的英文动词用法，不属于旧标识。同时确认新标识存在：`memory_recall`、`memory_write`、`memory-together`、`POST /memory-together/settings`、`X-Memory-Together-Settings: 1`、`$DSH_HOME/memory-together/`。出现任何不该有的命中都阻断发版。

7. **真实模型观察（L4，需预算授权）。** 在隔离的真实 DSH Web 宿主中按[测试与验收](docs/testing.md)的观察清单（O-01–O-08）用真实模型自然对话：未说“记住”时是否自主写入、无值得记时是否跳过、新信息下是否改写并同步 `description`、是否合并重复和冲突、是否遵从明确遗忘、是否保持静默不汇报记忆操作、是否正确搜索与换词、是否守住凭据与猜测边界。运行前说明范围、场景 / 次数与 token 上限并取得明确授权，记录实际模型、用量、日期、观察与证据；未经授权不运行。未观察或证据不足的项在验证记录与发布说明中写 `unverified`，不得宣称已验证，也不能拿 L1 / L3 结果代替。

8. **隔离安装验收。** 在全新的隔离 DSH Web profile 中按 README 安装准备发布的来源（`github:ChosenEcho/memory-together`，或当前 DSH 支持的等价方式）；完整重启 Harness。核对：设置页出现 Memory Together 页签与九张空主题卡片；首次启用只在 `$DSH_HOME/memory-together/` 下创建九类空主题与索引（空记忆）；只出现 `memory_recall`、`memory_write` 两个记忆工具；正常对话区没有记忆提示、徽标或确认框（宿主自身的工具调用卡片除外）；关闭 / 开启、归档恢复 / 彻底删除、清空（本地确认）行为符合产品规范；关闭记忆或卸载插件后不再注入。记录环境、步骤、实际结果与限制。

9. **发布说明与打 tag。** 发布说明写清：全新插件 0.1.0 起点；不迁移、不读取、不删除旧 `dsh-explore-together` 的数据；安装前先禁用或卸载旧插件；已知限制（宿主可能展示工具调用卡片、没有证据 / 来源 / 回滚 / 同步 / 加密、模型自主行为依赖真实模型）；实际验证结果与未验证项。只给通过上述检查的同一提交打 `v0.1.0`（或与实际版本对应的 tag），不把未验证项写成通过。

## 安装、升级与回滚

### 安装

- 先禁用或卸载旧插件 `dsh-explore-together`（例如 `dsh plugin --profile web remove dsh-explore-together`），并备份 Harness profile；不要同时启用两个记忆插件。
- 在 DeepSeek Harness Web profile 中运行 `dsh plugin --profile web add github:ChosenEcho/memory-together`。
- 完整重启 Harness。首次启用自动在 `$DSH_HOME/memory-together/` 创建九类空主题与索引，默认开启，没有首次建档或选择档案流程。
- 卸载新插件：`dsh plugin --profile web remove dsh-memory-together`。默认保留 `$DSH_HOME/memory-together/`；需要删除数据时由用户在设置页清空全部记忆，或卸载后由用户自行删除该目录。

### 回滚

- 0.1.0 是全新插件的第一个版本，没有更早的新版本可回滚。需要回到旧插件时：先卸载或禁用 `dsh-memory-together`，再按旧插件自己的安装说明重新安装并启用 `dsh-explore-together`；两个插件不要同时启用。
- 回滚不会把 0.1.0 写入的新记忆迁移成旧插件可读的数据，旧插件也不会读取 `$DSH_HOME/memory-together/`。新数据目录默认原样保留；如需保留，请先备份整个 `$DSH_HOME/memory-together/`，确认不再需要后再由用户手动删除。
- 旧插件原有的数据不受本次安装、卸载或回滚影响；在旧插件重新启用后按其自身版本能力使用，Memory Together 不负责迁移或转换它。
- 新记忆没有应用内版本回退或全文历史；升级、重装或回滚前请备份 `$DSH_HOME/memory-together/` 与 Harness profile。归档项只存在于 `memory/.archive/`，清空全部记忆或彻底删除归档后无法恢复。

## 旧数据边界

- Memory Together 只读写 `$DSH_HOME/memory-together/`（`$DSH_HOME` 默认 `~/.dsh`）；不扫描、不读取、不写入、不转换、不删除旧 `dsh-explore-together` 的数据目录、数据库或其中内容，不提供迁移入口或迁移工具。
- 安装说明要求先禁用或卸载旧插件；旧数据不迁移、不读取、不删除，原样留在磁盘上。两个插件不要同时启用，避免同时向同一批预设注入记忆能力。
- 新插件首次启用即空记忆（九类空主题），不会从旧数据生成内容；旧工具、旧路由、旧请求头、旧上下文名与旧档案 / 证据模型不保留、不提供别名。
- 卸载新插件默认保留新数据目录；清空新数据只能由用户在设置页主动操作，或卸载后由用户自行删除 `$DSH_HOME/memory-together/`。

## 发版后

- 核对公开仓库页面、tag、归档内容与 README 安装说明；确认 `docs/implementation-plan.md`、`docs/architecture-contract.md` 等内部稿没有进入发布包。
- 在全新的隔离 profile 中按 README 流程从公开来源重新安装一次，确认首次启用仍为空记忆，设置页与工具清单符合预期。
- 归档本版本的验证记录、发布说明中的限制与未验证项；后续版本变更时同步更新本清单、[测试与验收](docs/testing.md)与[产品设计与行为规范](docs/product-design.md)。
