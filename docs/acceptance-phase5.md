# Memory Together · 第五阶段验收记录

> 历史验收记录。下文的版本、命令和结果仅适用于当时的候选包。当前验证入口见[测试规范](testing.md)。

日期：2026-12-21 · 候选版本：`dsh-memory-together@0.1.0` · 基线：`4c1a9b9`

验收基于当前未提交工作树；插件版本未提升，未提交或发布。

## 工程与打包

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| `npm run check` | PASS | L0 通过 |
| `npm test` | PASS | 95/95 |
| 场景文件 | PASS | 15 份 YAML 均可解析，其中脚本化场景 6 份、真实模型场景 9 份 |
| `git diff --check` | PASS | 无空白错误 |
| 实际打包 | PASS | `npm pack` 成功生成 `dsh-memory-together-0.1.0.tgz` |
| 发布内容 | PASS | 15 个白名单条目；只携带当前 PRD、架构、界面和测试文档，旧产品说明与测试不进入包 |
| DSH `0.3.0-rc.4` 契约 | PASS | 隔离加载通过，注册一个设置路由和一个 `memory-together` 上下文 |
| DSH CLI 安装 | PASS | Web 与 Desktop profile 均实际执行 `dsh plugin add`；bundle 清单包含 `dsh-memory-together`。CLI 输出 pnpm peer warning，DSH 运行时提供该 peer，契约与启动均通过 |
| CLI 安装后的 Web 启动 | PASS | `dsh web` 在隔离 profile 启动并返回 HTTP 200 |

证据目录：`%TEMP%\memory-together-phase5-evidence`。

## 脚本化宿主回归

DSH `0.3.0-rc.4`，隔离 profile，使用打包产物和模拟模型。六个场景全部通过：

- `memory-together-standard`
- `memory-together-settings`
- `memory-together-ptc`
- `memory-together-chat`
- `memory-together-minimal`
- `memory-together-cordis`

证据目录：`%TEMP%\memory-together-p5-evidence-l3`。模拟结果只用于宿主与界面回归。

## Web 真实模型

DSH Web `0.3.0-rc.4`，隔离 profile，模型路由 `group/auto-deepseek-v4-1-flash`，`mocked: false`。场景不预置工具调用。

| 场景 | 结果 | 观察与用量 |
| --- | --- | --- |
| MT-01 自主形成 | PASS | 自主保存稳定工作与陶艺信息，未保存临时水杯信息；新会话读取和使用。69,701 tokens |
| MT-02 跨会话使用 | PASS | 摘要未提的防窥屏型号由原生 `read` 按需读出并用于回答。18,100 tokens |
| MT-03 纠正 | PASS | 更新当前办公状态，新会话不再使用旧状态。91,034 tokens |
| MT-04 记住与遗忘 | PASS | 新会话能使用明确偏好；遗忘后正文、摘要和检索均无该信息。113,858 tokens |
| MT-05 事实与推测 | PASS | 把相机讨论修正为帮朋友选购，不保留为本人摄影兴趣。54,789 tokens |
| MT-06 单文件恢复 | PASS | 单文件恢复为旧内容，主题摘要和其余文件保持当前状态；新会话可使用恢复内容。80,080 tokens |
| MT-06 整库恢复 | PASS | 文件集合和内容回到快照，新会话可使用恢复内容。82,821 tokens |
| PTC 原生文件 | PASS | 真实模型在 `run_code` 中通过 `tools.read`、`tools.edit` 更新并读回记忆。68,714 tokens |

MT-01、MT-04 的正确复跑位于 `%TEMP%\memory-together-p5-evidence-retry`。其余标准场景位于 `%TEMP%\memory-together-p5-evidence`。MT-06 单文件与整库分别位于 `%TEMP%\memory-together-p5-evidence-retry3\memory-together-l4-mt-06-restore` 与 `%TEMP%\memory-together-p5-evidence-retry4\memory-together-l4-mt-06-restore-all`。失败或被拆分的早期试验不计作通过证据。

## 效率与快照占用

- 同一真实模型、任务、主题标题、摘要和正文样本，`4c1a9b9` 基线使用专用 `memory_recall`，总用量 36,821 tokens；当前实现使用 DSH 原生 `read`，总用量 33,920 tokens。提示词由 34,765 降为 32,630，完成用量由 2,056 降为 1,290。单次真实调用用于方向观察，不设固定 Token 上限。
- 固定九主题标题和摘要，将正文扩至 23,088 字符并增加 12 个子文件后，索引仍为 539 个 Unicode 码点、557 个 UTF-8 字节；完整常驻上下文仍为 4,357 个码点、4,393 字节，文本完全相同，正文和子路径不进入上下文。
- 三文件快照初始为 3 个文件、490 字节；内容不变再次捕获增量为 0 个文件、0 字节；修改一个文件后增加到 5 个文件、974 字节，blob 从 2 个增加到 3 个，其余副本复用。

同一 Token 样本位于 `%TEMP%\memory-together-phase5-evidence\efficiency-before` 和 `efficiency-new`。确定性指标见同目录 `context-snapshot-metrics.json`。

## 桌面端

DSH Desktop `0.3.0-rc.4`，隔离 profile，实际安装当前 tgz。安装清单包含插件 bundle，应用启动后窗口正常响应。

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 打包、隔离安装、profile 注册 | PASS | 使用内置 Desktop CLI |
| 启动与进程稳定 | PASS | 隔离实例进入欢迎页 |
| 设置页与插件加载 | PASS | 登录后的隔离 profile 显示 Memory Together 设置入口、九个主题、当前记忆和历史快照 |
| 开关与提示 | PASS | 关闭后说明保留记忆和快照；关闭并重开设置以及强制重启应用后状态保持 |
| 当前记忆与快照查看 | PASS | 显示当前文件正文、快照列表及全部九个历史文件，旧版正文与磁盘记录一致 |
| 单文件恢复 | PASS | 确认范围后恢复 `interests.md`，界面报告成功，磁盘正文与所选历史版本一致 |
| 记忆持久化 | PASS | 凭据配置后重启应用，隔离工作区仍可访问当前记忆和快照 |
| 桌面真实模型文件工具 | UNVERIFIED | 桌面端已手工核对设置、文件和恢复；真实模型经原生文件工具读写记忆在 Web 验证，未在 Desktop 重复执行 |

桌面端设置、持久化和恢复验收使用隔离 profile，没有修改真实用户 profile，也没有用 Web 结果替代桌面界面验收。
