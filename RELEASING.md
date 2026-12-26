# Memory Together 发布清单

按本仓[产品需求](docs/PRD.md)和[测试与验收](docs/testing.md)核对候选版本。alpha 分支保留 `dsh-memory-together@0.4.0`，验收使用本地打包产物。见[变更记录](CHANGELOG.md)和[安装与升级](README.md#安装与升级到-040)。

## 0.4.0 安装与回滚

- 按 README 安装本分支生成的 tgz。先停用旧 Explore，不读写或迁移其数据。升级前停止写入，退出宿主并备份 profile 与整个 `$DSH_HOME/memory-together/`。升级后核对开关、当前主题、关联笔记和历史快照。不要清空或删除数据目录。
- 如需退回 0.3.2，先停止宿主，另外备份当前状态。移除插件并恢复与旧包兼容的宿主后用 `dsh plugin --profile web add github:ChosenEcho/memory-together#v0.3.2` 装回原版，重启核对。回退程序不会自动回退数据。必要时在宿主停止时保留现有目录副本，再从升级前备份恢复，单独处理升级后新增的内容。

## 包与环境基线

| 项目 | 0.4.0 基线 |
| --- | --- |
| 仓库 | `memory-together`（全新仓库，不沿用旧插件仓库） |
| npm 包 | `dsh-memory-together@0.4.0`，MIT，版权人 ChosenEcho |
| 运行环境 | DeepSeek Harness Web `0.4.0-alpha.2`，Node.js `>=24`（以 `package.json` 的 `engines` 为准） |
| 包导出 | `.` → `index.mjs`；`./runtime` → `runtime.mjs`；`./client` → `client.js`；`./package.json`；`./locale/en.json` 与 `./locale/zh.json` |
| 补丁入口 | `dsh.bundle.patch` → `cordis.patch.yml`，只插入 `memory-together-settings` 与 `memory-together-runtime` 两个 Host 条目，不声明或覆盖 Agent 预设 |
| 客户端 | `dsh.client`：`platform: "web"`、`immediately: true`、只声明设置页 UI 注入依赖；只注册设置页签，不注册对话入口或会话头部徽标 |
| 模型工具 | 使用 DSH 原生文件工具，不注册专用记忆工具 |
| 数据目录 | `$DSH_HOME/memory-together/`（`$DSH_HOME` 默认 `~/.dsh`） |

## 发版前检查

1. 核对候选提交、版本、许可证、安装说明、`engines`、导出、补丁和设置入口。对照依赖声明与接口契约检查最低兼容版本。
2. 针对同一候选版本运行 `npm run regression` 执行[本仓 L0–L2](docs/testing.md)，保留用例结果、运行环境、跳过项和失败证据。
3. 用 `npm pack --dry-run --json` 对照 `files` 白名单，检查运行文件、资源和许可齐全。排除测试、内部稿、缓存、凭据及用户数据。核对制品内的旧标识与实际入口。
4. 发布说明列出兼容性、数据边界、已知限制和未验证项。只为核验过的同一提交打对应版本标签。

## 自选检查

以下两项均可独立跳过，不影响发布。

- L3 可将候选包装入隔离 DSH，核对设置页、原生文件工具、权限、记忆持久化、快照恢复与清空。确认停用后停止注入，卸载保留用户数据。
- L4 可在已有授权和预算内选做 MT-01 至 MT-06，记录实际用量、结果和证据。模拟结果不能代替真实模型观察。

## 历史记录 · 仅适用于 0.1.0 的安装、升级与回滚

### 安装

- 先禁用或卸载旧插件 `dsh-explore-together`（例如 `dsh plugin --profile web remove dsh-explore-together`），并备份 Harness profile；不要同时启用两个记忆插件。
- 在 DeepSeek Harness Web profile 中运行 `dsh plugin --profile web add github:ChosenEcho/memory-together`。
- 完整重启 Harness。首次启用自动在 `$DSH_HOME/memory-together/` 创建九类空主题与索引，默认开启，没有首次建档或选择档案流程。
- 卸载新插件：`dsh plugin --profile web remove dsh-memory-together`。默认保留 `$DSH_HOME/memory-together/`；需要删除数据时由用户在设置页清空全部记忆，或卸载后由用户自行删除该目录。

### 回滚

- 0.1.0 是全新插件的第一个版本，没有更早的新版本可回滚。需要回到旧插件时：先卸载或禁用 `dsh-memory-together`，再按旧插件自己的安装说明重新安装并启用 `dsh-explore-together`；两个插件不要同时启用。
- 回滚不会把 0.1.0 写入的新记忆迁移成旧插件可读的数据，旧插件也不会读取 `$DSH_HOME/memory-together/`。新数据目录默认原样保留；如需保留，请先备份整个 `$DSH_HOME/memory-together/`，确认不再需要后再由用户手动删除。
- 旧插件原有的数据不受本次安装、卸载或回滚影响；在旧插件重新启用后按其自身版本能力使用，Memory Together 不负责迁移或转换它。
- 快照按分级规则保留，可在设置页恢复单个文件或整个记忆库。清空全部记忆会同时删除当前内容和全部快照，无法恢复。升级、重装或回滚前仍应按需备份 `$DSH_HOME/memory-together/` 与 Harness profile。

## 0.1.0 旧数据边界

- Memory Together 只读写 `$DSH_HOME/memory-together/`（`$DSH_HOME` 默认 `~/.dsh`）；不扫描、不读取、不写入、不转换、不删除旧 `dsh-explore-together` 的数据目录、数据库或其中内容，不提供迁移入口或迁移工具。
- 安装说明要求先禁用或卸载旧插件；旧数据不迁移、不读取、不删除，原样留在磁盘上。两个插件不要同时启用，避免同时向同一批预设注入记忆能力。
- 新插件首次启用即空记忆（九类空主题），不会从旧数据生成内容；旧工具、旧路由、旧请求头、旧上下文名与旧档案 / 证据模型不保留、不提供别名。
- 卸载新插件默认保留新数据目录；清空新数据只能由用户在设置页主动操作，或卸载后由用户自行删除 `$DSH_HOME/memory-together/`。

## 0.4.0 发版后

- 核对公开仓库页面、tag、归档内容与 README 安装说明；确认 `docs/implementation-plan.md`、`docs/architecture-contract.md` 等内部稿没有进入发布包。
- 核对插件索引中的包名、版本及来源提交与标签一致，等待公开索引同步后再宣告索引可用。
- 自选 L3 在全新的隔离 profile 中按 README 流程从公开来源重新安装一次，确认首次启用仍为空记忆，设置页与工具清单符合预期。
- 归档本版本的验证记录、发布说明中的限制与未验证项。
