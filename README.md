<p align="center"><img src="icons/icon.png" width="88" alt="一起记忆图标"></p>

<a id="一起记忆--memory-together--dsh-memory-together"></a>

# 一起记忆 · Memory Together

让 DeepSeek Harness 在新对话里沿用你的偏好，接着上次的项目进度聊。

[一起试试](https://github.com/ChosenEcho/try-together) · [安装指南](https://github.com/ChosenEcho/try-together/blob/main/document/install.md) · [数据与隐私](https://github.com/ChosenEcho/try-together/blob/main/document/privacy.md) · [常见问题](#常见问题) · [反馈问题](https://github.com/ChosenEcho/try-together/issues/new/choose)

<a id="首次启动与验收提示"></a>

## 先试一次

1. 打开「设置 → 一起记忆」，确认「长期记忆」已开启。首次使用时会看到九个空主题。
2. 在有文件读写权限的对话里说「以后比较方案时，先给我建议，再用表格列出取舍。」等本轮结束，到「当前记忆」搜索「表格」，看看 AI 怎样整理了这条偏好。
3. 新建对话，问「我想保存几年的旅行照片，选移动硬盘还是家庭存储服务器？」看看回答是否先给建议，再列表比较。

AI 可能换一种说法记录偏好，也可能没有写入。搜索无结果时，可以打开主题查看正文。插件不会在聊天里弹出保存提示。

[周末读书会实机示例](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起记忆) · [下载 21 秒演示](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/memory.mp4)　示例使用脚本模型。

[![一起记忆 · 搜索读书会](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/memory-search.png)](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起记忆)

<a id="安装与升级到-040"></a>

## 安装与升级

[复制安装源地址](https://chosenecho.github.io/try-together-index/) · [让 AI 用命令行安装](https://github.com/ChosenEcho/try-together/blob/main/document/install-ai.md)

[0.4.0 版](https://github.com/ChosenEcho/memory-together/blob/main/CHANGELOG.md)适用于 **DeepSeek Harness Web `0.3.0-rc.1` 至 `0.3.0-rc.5`**，需要 Node.js 24 或更高版本。本指南以 Web 配置为例。

1. **升级前备份。** 确认当前 profile 和 `$DSH_HOME`（默认 `~/.dsh`）。等写入结束，退出 Harness，把 profile 和整个 `$DSH_HOME/memory-together/` 复制到受保护的位置。升级无需清空记忆。
2. **从 Explore 切换时先停用旧插件** `dsh-explore-together`，不要同时启用两者。一起记忆不会读取、迁移或删除 Explore 数据。需要沿用的偏好可在新对话里重新告诉 AI。
3. 先在「插件 → 实验性插件」开启「自定义插件索引」，再在「发现 → 添加索引源」中添加系列索引 `https://chosenecho.github.io/try-together-index/index.json`，刷新后搜索「一起记忆」。核对包名 `dsh-memory-together`，首次安装后启用，已有同名包且显示「更新」时选择更新。
4. 完整重启 Harness，核对插件版本和「设置 → 一起记忆」中的开关、主题、关联笔记及历史快照。若旧记忆意外变空，先停止写入，保留现场和备份，核对 profile 与 `$DSH_HOME`。

也可单独用 GitHub 标签安装。以下以 `web` profile 为例。已装同名包时，备份后先按[卸载与回退](#卸载与回退)移除旧包，保留数据目录。装好后同样重启并核对。

```sh
dsh plugin --profile web add github:ChosenEcho/memory-together#v0.4.0
```

<a id="核心体验"></a>
<a id="检索与维护"></a>

<a id="正常对话静默自主维护"></a>

## 使用方法

平时正常聊天即可。AI 会自行判断哪些信息值得长期保留，也可以根据你的要求更正或删除。比如说「以后比较方案仍然先给建议，但不用表格了」，再到设置里核对旧偏好是否已更新。

<a id="设置页"></a>
<a id="九类主题"></a>

### 查看和恢复

在「设置 → 一起记忆」中可以进行以下操作。

- **当前记忆**支持搜索和只读查看。点开主题可看正文和关联笔记。九类主题涵盖生活条件、社会关系、身份与处境、个人经历、知识与能力、兴趣与愿望、价值观、活动与作品，以及未来的可能性。
- **历史快照**按日期列出保留的版本。选中时间点，打开文件并确认「恢复这份记忆」，只会替换该文件，其他主题摘要不会随之更新。「恢复全部记忆」会把整库还原到该时间点，之后新增的笔记会从当前库移除。
- 恢复前若当前库有变化，插件会先保存快照，即使长期记忆已关闭。保存失败会中止恢复。若会话正在写入，请等写入结束后再恢复或清空。

### 暂停、忘掉一条或永久清空

| 你的目的 | 操作和影响 |
| --- | --- |
| 暂停使用 | 关闭「长期记忆」。后续轮次停止注入记忆，插件释放追加的写权限。原有记忆和快照保留，仍可查看、恢复和清空。 |
| 忘掉一条 | 告诉 AI「忘掉我对比较表格的偏好」，再检查当前正文和摘要。历史快照可能仍有旧内容，恢复时可能带回来。 |
| 删除全部记忆和快照 | 先关闭「长期记忆」并等操作结束。在「当前记忆」清空搜索并返回列表，或打开「历史快照」列表，在底部点「清空全部记忆」，勾选「我了解此操作无法撤销」，确认「永久清空」。九个主题重置为空，开关状态不变。**此操作无法撤销。** |

<a id="数据目录与生命周期"></a>

## 数据与隐私

**同一 `$DSH_HOME` 下的对话和工作区共用一份记忆。** 长期记忆默认开启。插件不做云同步或加密。请保护本机账户、磁盘和备份。模型指引要求跳过凭据，但无法保证过滤所有敏感信息，请勿发送密码或令牌。

<a id="每轮只注入索引"></a>

### 模型能看到什么

开启后，在允许的预设中，每轮首次组装系统提示词时，插件向模型提供[英文指引](guidance.md)、本机记忆目录的绝对路径和九个主题的索引。索引最多 3,000 字符，包含相对路径、标题、内容状态和可容纳的摘要，不附正文或子文件清单。同轮复用这份索引，摘要变化下一轮生效。

模型按需使用 DSH 原生文件工具 `glob`、`grep`、`read` 查找和读取记忆。命中的文件名、片段或正文可随工具结果发送给模型。模型可用 `edit`、`write`、`apply_patch` 自主整理或删除内容，无需逐条确认。

**关闭、清空或卸载都无法撤回已发送给模型的内容**，也不会删除聊天记录或你另存的备份。正在执行的操作可能继续。

<a id="原生工具与权限"></a>

### 文件权限和本地副本

在 `workspace-write` 模式下，插件只为当前会话追加 `memory/` 的写权限，不扩大到父目录或 `snapshots/`。Windows 下这份授权只适用于 DSH 原生文件工具。只读模式仍然只读。会话结束或停用插件时释放相应授权，宿主原有权限不变。

`$DSH_HOME/memory-together/` 下有以下内容。

| 路径 | 用途 |
| --- | --- |
| `memory/` | 明文 Markdown。九个主题根文件可清空，请勿改名、移动或删除。子目录可保存关联笔记。 |
| `snapshots/` | 快照清单和文件副本，不参与日常检索或自动注入。 |
| `state.json` | 切换后保存长期记忆开关状态。 |
| `.journal/` | 恢复或清空时用于中断恢复的临时日志。 |

每轮准备记忆上下文前检查一次快照，内容有变化才保存。最近 24 小时全部保留，满 1 天、7 天、30 天、365 天后分别按小时、天、周、月各留一份。快照用于找回误删内容，无法追溯每次编辑或原话来源。

## 卸载与回退

- **卸载并保留数据**时，等写入结束，备份后在插件管理中移除 `dsh-memory-together`，或执行 `dsh plugin --profile web remove dsh-memory-together`，再重启 Harness。卸载默认保留本地目录。
- 要**彻底删除本地插件数据**，卸载前先按上文永久清空。卸载并退出 Harness 后，核对实际 `$DSH_HOME`，只删除其中的 `memory-together/` 目录。另存的备份需单独处理。
- **回退版本**时，先保留现有目录副本，移除当前包，将安装命令中的 `v0.4.0` 换成之前使用的标签。若需还原数据，在 Harness 停止时恢复升级前的整份备份，另行处理升级后新增的内容。重启后核对。回到 Explore 前须先停用一起记忆，新记忆不会转入 Explore。

<a id="已知限制"></a>

## 常见问题

### 为什么能聊天，却记不住？

检查开关、预设、文件工具和写权限。默认支持 `standard`、`chat`、`ptc`、`minimal`、`cordis`。自定义和内部预设默认不注入。`config.presets` 可覆盖名单，空数组会停用所有预设的注入。插件不会给预设补装工具。即便工具齐全，是否写入和使用记忆仍取决于模型。

<a id="容量起步值"></a>

### 为什么看不到刚才的快照？

本轮写入通常要到下一轮检查时才会保存。若快照失败，例如整库超过 500,000 字符，本轮会跳过记忆注入和追加写授权，普通对话仍可继续。先备份再整理过大的文件，下一轮会重新检查。

### 为什么聊天里还有文件操作卡片？

卡片由 Harness 展示。一起记忆不注册专用记忆工具，也不添加聊天徽标或保存回执。

若仍有问题，请[反馈问题](https://github.com/ChosenEcho/try-together/issues/new/choose)，附上 Harness 和插件版本、预设、权限模式及脱敏复现步骤。请勿上传记忆文件、快照或含私人路径的截图。

<a id="开发与测试"></a>

## 开发与维护

从[文档导航](https://github.com/ChosenEcho/memory-together/blob/main/docs/README.md)和[开发约定](https://github.com/ChosenEcho/memory-together/blob/main/AGENTS.md)开始。参阅[产品需求](docs/PRD.md)、[架构设计](docs/architecture.md)、[界面规范](docs/ui-design.md)与[测试规范](docs/testing.md)。

本仓无需构建。`npm run check` 检查清单，`npm test` 运行模块与集成测试。按测试规范配置 Python 后运行 `npm run regression`，核对[覆盖清单](https://github.com/ChosenEcho/memory-together/blob/main/docs/coverage.md)与[发布清单](https://github.com/ChosenEcho/memory-together/blob/main/RELEASING.md)。脚本回放不能证明真实模型会自主维护记忆。

[MIT 许可证](LICENSE)
