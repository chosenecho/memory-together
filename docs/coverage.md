# 一起记忆 · 产品回归覆盖

范围为 [PRD](PRD.md)、[架构设计](architecture.md) 与 [设置界面](ui-design.md) 的工程断言。执行入口、两个验证入口和分层见[测试规范](testing.md)。表中英文文件名省略 `.test.mjs`，括号内为可搜索的用例名片段。P01–P19 对应 [product-regression.test.mjs](../product-regression.test.mjs) 中的 `MT-Pxx`，同一编号按场景展开。`Property memory maintenance...` 是按种子运行的性质测试；单点变异清单见 [tests/regression/mutations.json](../tests/regression/mutations.json)，命令与判定见[测试规范](testing.md#性质测试与变异测试)。

新增用例用 Node.js 24 执行对应测试文件，例如 `node --test product-regression.test.mjs` 或 `node --test regression.test.mjs runtime.test.mjs client.test.mjs`；`npm test` 运行全部 `*.test.mjs`。[存储夹具](../tests/product/library.mjs)使用临时库、真实设置路由、运行时、文件和快照，替代宿主事件、授权登记、文件锁与原子写接口。[页面夹具](../tests/product/page.mjs)加载原始客户端，调用注册页的事件与副作用，检查组件参数、请求和回读结果。断言以需求行为和应保持不变的状态为准，不绑定私有方法名或代码书写形式。以下是覆盖清单，每次执行结果以当次报告为准。

## 本次重整重点

| 需求 | 工程断言（文件 · 用例） | 反例或边界 |
| --- | --- | --- |
| 每轮只从一次原始采集派生索引；不再次全库扫描，不把正文带入常驻上下文 | regression（`MT-10: derive state once`）在含嵌套子目录和子文件的内存树上统计实际 `readdirSync` / `readFileSync`：每次采集每个根文件和子文件只读取一次、目录枚举不超过安全遍历加原始扫描两遍；同时保留公开 `snapshotFiles` 调用次数与 `summary` / `readIndex` / `readActive` 不可用保护。regression（`MT-09: raw backup bypasses index`）同样核对实际枚举/读取次数与公开入口保护。runtime（`turn preparation uses the captured index`）统计轮准备和同轮复用的实际文件访问，并让公开全库重扫入口不可用。memory-store / runtime（`expanding root bodies`）核对扩大正文与子文件后上下文文本与长度不变。 | 内部在采集后重复 `_scanState({ raw: true })` 会多枚举目录并重复读取子文件，直接失败；调用公开重扫入口、额外采集、把正文或子文件内容写入索引也会失败。 |
| 快照保存原文，独立于标题、摘要和索引；排版变化也是内容变化 | regression（`formatting-only changes create a new raw snapshot`）用仅换行/BOM 不同的同一主题验证生成新清单、索引文本不变、恢复得到各自原始字节；regression（`MT-09: raw backup bypasses index`）在公开展示/索引入口不可用、实际文件只按原始采集读取时保存 BOM、CRLF 和旧式故障文本并原样恢复；memory-store（`MT-09`、`MT-10`）核对缺标题、缺摘要、断链、异常排版与关联状态。 | 按规范化内容去重、按索引内容判断是否变化、内部重复扫描、恢复时补文件头或丢 BOM 都会失败。 |
| 缺标题或摘要不撤销权限；缺失主题保留路径并标缺失 | runtime（`removing title and summary keeps the turn grant usable...`）在轮内去掉标题和摘要后核对原授权仍有效、下一轮生成 `Has notes` 索引且旧摘要消失；runtime（`missing topics stay Missing...`）核对缺失根文件在注入索引中标 `Missing`，其他主题摘要仍在，重建后下一轮恢复。 | 把去标题/摘要当成失败、撤销授权、省略缺失主题或误标空白都会失败。 |
| 单文件与整库恢复按清单精确执行，不联动改写 | regression（`whole restore mirrors the manifest`）在快照后重建缺失主题并新增笔记，整库恢复后这些内容移除、清单逐项一致且缺失状态重现；product P08 / P15 核对空白主题只清根文件、同名路径按精确路径恢复；regression（`M-C`）核对无关文件字节与文件标识不变；product P17 核对恢复后新运行时与设置重读。 | 整库恢复与当前库合并、单文件恢复波及目录或其他摘要、依赖缓存旧摘要都会失败。 |
| 清空前备份、失败回滚与损坏历史边界 | regression（`failed clear rolls back memory and history at every write phase`、`interrupted clear recovers history and memory together at prepared/applying/displaced/committed`）覆盖清空各阶段失败/崩溃后当前记忆与快照成对回滚或完成；regression（`clear all removes damaged history with the memory and keeps the switch`）确认损坏清单和孤儿副本不阻止永久清空，且开关保持；product P09 / P10 核对忙碌保护、备份失败、确认后在开关两态下的清空结果。 | 某一阶段只回滚记忆或只回滚快照、损坏历史阻止清空、清空后残留清单/副本或误改开关都会失败。 |
| 整库恢复提交失败回滚与重试 | regression（`failed whole restore rolls back current memory and keeps pre-restore history at every commit phase, then retry restores the manifest`）在 prepared/applying/displaced/applied 四阶段注入存储失败：恢复前变化已写入备份历史，当前库和未涉文件字节不变、缺失主题保持缺失、无残留 journal；重试后按清单精确还原 BOM/CRLF 原文并保留备份。product（`Property memory maintenance...`）在随机序列中同样核对恢复行为、恢复前备份和故障回滚。 | 恢复失败后改坏目标或兄弟文件、丢失恢复前备份、重试不按原文清单还原、留下半应用目录或 journal，或把缺失主题补空都会失败。 |
| 多写入者并发与恢复/清空边界 | product P19 在两个真实运行时写入意图同时未完成时核对：单个写入者结束不解锁，清空、整库恢复和单文件恢复持续返回忙碌且不改变库与历史；两者都结束后单文件恢复只改目标、保留其他文件与工作区外文件、新增恢复前备份；随后清空删除当前内容与全部历史并保持开关。 | 任一写入者未结束时提前放行清空或恢复、单文件恢复联动其他文件、恢复前不备份、清空漏删内容/历史或误改开关与工作区外文件都会失败。 |
| 可复现性质测试与变异样本 | product（`Property memory maintenance matches a seeded reference model and preserves untouched bytes and switch`）用默认种子 20261230，`TEST_SEED` 覆盖为十进制 uint32，伪随机序列覆盖写入、删除、快照去重、单文件/整库恢复、开关切换、清空和各阶段故障注入，以独立参考模型核对实际字节、未涉文件、快照清单与摘要。`npm run test:mutation` 在临时副本对 6 条单点变异校验正常对照与断言失败（`ERR_ASSERTION`）。 | 未涉文件字节变化、恢复/清空结果偏离参考模型、未变化仍新增快照、故障回滚或历史不一致、种子不可复现，或变异样本未按指定断言失败都会阻止通过。 |
| 显式选择 PTC 后的 逐请求工具集合与既有包含检查 | 隔离宿主 `memory-together-ptc` 的读取、写入和回读场景逐请求指定 `offered_only: [run_code]`，并保留包含检查、文件内容与程序内回读断言；`memory-together-standard` 保留原有包含判断。`tests/test_regressions.py` 用既有请求快照覆盖请求间差异、缺失/多出工具和缺请求，并用额外 `write` 反例定位请求。 | 同轮并集含 `run_code`、某次漏掉 `run_code`、或任何请求额外暴露顶层 `write` 都会使精确集合断言失败；未启用该断言的场景仍沿用包含判断。 |

## PRD

| 章节 | 现有断言 | 关键边界与未覆盖项 |
| --- | --- | --- |
| 自主记忆 | client（`guidance respects`）检查明确记忆请求、单次任务和 AI 草稿相关指引；integration（`native memory files`）验证原生文件跨会话使用；runtime（`switching memory off`）核对关闭和卸载时释放授权。 | P02、P04、P11 验证关闭时在途操作、停止注入、开关持久化与资料保留。AI 自主取舍、纠错和实际回答质量仅作按需诊断观察，不作为验收标准。 |
| 记忆组织与使用 | memory-store（`ensure`、`two stores`、`MT-09`、`shared index`）覆盖九个路径、目录隔离、标题摘要降级和 3000 码点边界；runtime（`native tool systems`、`only the exact`、`expanding root bodies`）核对预设工具、授权范围与上下文稳定。 | P01、P02 验证只读、同 ID 不同会话及并行授权隔离。P05、P17、P18 逐项核对原文、恢复后新索引与界面；正文、子文件、过期摘要不能代替有效摘要。 |
| 减少无效检索 | memory-store（`MT-10`、`recall search`）覆盖空白、关联、未归属、断链、预算与搜索；runtime（`turn preparation uses the captured index`）核对复用一次采集；regression（`MT-10: derive state once`）核对无新增快照时仍派生状态且不全库重扫。 | P06、P13、P18 验证未知不判空、未归属可搜、分页变化可恢复、超预算摘要仍能检索。模型选读、批量调用、缓存命中与耗时的真实模型对照仅作按需诊断，不设验收阈值。 |
| 提示词设计 | client（`guidance respects`）检查指引内容；integration（`native memory files`）与 runtime（`first assembly`）检查首次组装的指引、目录、索引及同轮复用。runtime 另核对按需跨主题查证、最小必要读取和冲突确认，防止恢复固定检索顺序或提前停止指令。 | P01、P04、P17 核对失败轮和旧轮不注入，后续轮次仅使用有效内容。指引简练度与模型遵从性不作质量验收。 |
| 快照与恢复 · 日常备份 | snapshots（`capture deduplicates`、`atomic writes`、`content-addressed`）覆盖去重、损坏副本修复与占用；regression（`precise retention`、`M-A`、`same millisecond`、`formatting-only changes`）核对分级边界、引用保护、内容/排版变化与原文保存；integration（`snapshot failure`）覆盖清单写失败。 | P01 对副本写失败核对同轮并发、其他会话、历史不变和下轮回读。P02 验证迟到的成功备份不能恢复已撤销的授权。runtime（`removing title and summary`）核对仅排版/元数据变化也进入下一轮快照与索引，原授权可用。 |
| 快照与恢复 · 恢复及清空 | snapshots（`disabled file`、`gate`、`invalid ids`、`manifests reject`）与 regression（`failed backup`、`late disk edit`、`failed clear rolls back`、`interrupted clear`、`whole restore mirrors`、`clear all removes damaged history`、`failed whole restore rolls back`）覆盖开关矩阵、备份失败、并发修改、清单精确还原、日志恢复、恢复/清空失败回滚和损坏历史下的清空；product（`Property memory maintenance...`）补充带种子的恢复、清空与故障组合；runtime（`pre-maintenance turn`、`live grant reconciles`）核对并发与缓存失效。 | P03、P04、P16 覆盖备份中新增或删除、关闭时仍有写入、维护中与完成后的写入隔离及新轮恢复。P07–P10、P14、P15、P17 从界面核对 MT-06、MT-09 的恢复范围、原文、备份与清空结果；P19 核对多写入者结束前不提前放行清空/恢复、单文件恢复不牵连非目标，以及清空后的历史与开关状态。真实宿主中的跨进程锁、断电恢复和 OS 级文件系统语义未在 L0–L2 覆盖。 |

## 设置界面

| 章节 | 对应断言 |
| --- | --- |
| 页面与导航 | client（`A V2`）检查布局声明。P05、P07、P10、P12 验证列表和详情互换、逐层返回、跨标签保留搜索词、清空入口显隐、迟到读取不跳页。 |
| 长期记忆开关 | settings（`on/off persist`）和 client（`switch rechecks`）核对持久化及响应丢失。P11 检查未知状态不显示关闭、提交防重、失败只提示一次并按原目标重试。P05、P07、P09、P10 在关闭时继续管理。 |
| 当前记忆 · 主题与摘要 | memory-store（`settings projection`）、client（`explicit title`）检查自定义标题与归属。P05、P06、P08、P18 检查九项顺序、多行引用、仅摘要、仅关联、未知、空白、缺失与不可读，修复后重读。 |
| 当前记忆 · 搜索与键盘 | memory-store（`recall search`）检查检索和游标。P05、P06、P09、P12、P13 检查组词、去空白、方向键、Enter、Esc、命中标记、部分失败、过期响应、失效游标及历史内容不混入。 |
| 当前记忆 · 阅读与返回 | client（`rendering strips`、`all local linked`）检查图片和链接处理。P05、P08、P17、P18 检查标题摘要不重复、只读正文、帮助默认收起、关联笔记、回退目标和滚动值，读后核对原文。 |
| 历史快照 | client（`history groups`）覆盖本地日期与删除摘要。P07–P09、P14、P15 检查倒序和变更数、历史独立内容、同版本关联、空白和损坏版本，浏览不改库。 |
| 恢复与清空 · 确认内容 | client（`unacknowledged`）、settings（`snapshot actions`）检查未确认和非法范围。P07–P10、P15 核对时间、同名路径、空白后果、整库范围、取消、重新勾选与防重复提交。 |
| 恢复与清空 · 执行结果 | integration（`real SnapshotStore`）核对路由返回。P07–P10、P14 验证忙碌、备份失败和损坏时无误报或误写，重试保留对象，成功后回读当前详情或列表、提示、历史和开关。 |
| 宿主组件、视觉与国际化 | client（组件复用、locale registry）检查组件、八语词典参数、入口及卸载。P05 和 settings search 检查内置主题、自定义标题和搜索。P05、P07、P10 覆盖八语，P11、P15 在原页面切换中英文，核对用户标题、内容、搜索词、风险提示、操作对象和错误。 |
| 交互复验 | 首次与开关 P05/P11，搜索与返回 P05/P12/P13，局部异常 P06/P14/P18，快照与恢复 P07–P09/P15/P17，永久清空 P10。宿主适配仍需实机检查，检查顺序见[实际操作清单](testing.md#一起记忆实际操作清单)。 |

## 未覆盖的环境行为

- 页面层使用简化的 Hook、焦点和滚动对象。真实输入法、组件内部键盘行为、弹窗焦点循环、正文选区与复制、外部资源请求、主题切换、窄窗遮挡和对比度需在 Desktop/Web 复验。
- 写入冲突通过同进程事件与可控文件变化复现。真实 DSH 沙箱、跨进程锁、操作系统断电恢复和未发出宿主意图的外部写入不在保证范围内。
- 状态提取在备份流程中失败时的默认 `Unknown` 回退路径无法用常规文件样本稳定触发，未纳入自动化；备份本身失败的保护已由快照失败用例覆盖。
- L3 真实宿主与 L4 真实模型结果按需单独记录，不纳入日常工程回归，也不以模型回答质量作为通过条件。
