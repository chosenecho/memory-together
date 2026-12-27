# 一起记忆 · 产品回归覆盖

范围为 [PRD](PRD.md) 与 [设置界面](ui-design.md) 的工程断言。执行入口和分层见 [测试与验收](testing.md)。表中英文文件名省略 `.test.mjs`，括号内为可搜索的用例名片段。P01–P18 对应 [product-regression.test.mjs](../product-regression.test.mjs) 中的 `MT-Pxx`，同一编号按场景展开。

新增用例用 Node.js 24 执行 `node --test product-regression.test.mjs`。[存储夹具](../tests/product/library.mjs) 使用临时库、真实设置路由、运行时、文件和快照，替代宿主事件、授权登记、文件锁与原子写接口。[页面夹具](../tests/product/page.mjs) 加载原始客户端，调用注册页的事件与副作用，检查组件参数、请求和回读结果。runtime 的 alpha.2 用例模拟 Fork、同轮压缩重试、卸载、异步销毁和后台任务转移，未运行真实宿主。以下是覆盖清单，每次执行结果以当次报告为准。

## PRD

| 章节 | 现有断言 | 新增断言与边界 |
| --- | --- | --- |
| 自主记忆 | client（guidance respects）检查明确记忆请求、单次任务和 AI 草稿相关指引。integration（native memory files）验证原生文件跨会话使用。runtime（switching memory off）核对关闭和卸载时释放授权。 | P02、P04、P11 验证关闭时在途操作、停止注入、开关持久化与资料保留。MT-01–05 中 AI 自主取舍、纠错和实际回答留给模型专项。 |
| 记忆组织与使用 | memory-store（ensure、two stores、MT-09、shared index）覆盖九个路径、目录隔离、标题摘要降级和 3000 码点边界。runtime（native tool systems、only the exact）核对预设工具和授权范围。 | P01、P02 验证只读、同 ID 不同会话及并行授权隔离。P05、P17、P18 逐项核对原文、恢复后新索引与界面，正文、子文件、过期摘要不能代替有效摘要。 |
| 减少无效检索 | memory-store（MT-10）覆盖空白、关联、未归属、断链和预算。regression（derive state once）与 runtime（expanding root bodies）检查采集复用和上下文稳定。 | P06、P13、P18 验证未知不判空、未归属可搜、分页变化可恢复、超预算摘要仍能检索。模型选读、批量调用、缓存和耗时需 MT-10 实测。 |
| 提示词设计 | client（guidance respects）检查指引内容。integration（native memory files）与 runtime（first assembly）检查首次组装的指引、目录、索引及同轮复用。 | P01、P04、P17 核对失败轮和旧轮不注入，后续轮次仅使用有效内容。指引是否足够简练及模型遵从性未量化。 |
| 快照与恢复 · 日常备份 | snapshots（capture deduplicates、atomic writes）覆盖去重、损坏副本修复。regression（precise retention、M-A）核对分级边界和引用保护。integration（snapshot failure）覆盖清单写失败。 | P01 对副本写失败核对同轮并发、其他会话、历史不变和下轮回读。P02 验证迟到的成功备份不能恢复已撤销的授权。 |
| 快照与恢复 · 恢复及清空 | snapshots（disabled file、gate）、regression（failed backup、late disk edit、interrupted clear）、runtime（pre-maintenance turn）覆盖开关矩阵、备份失败、并发修改、日志恢复和过期写入。 | P03、P04、P16 覆盖备份中新增或删除、关闭时仍有写入、维护中与完成后的写入隔离及新轮恢复。P07–P10、P14、P15、P17 从界面核对 MT-06、MT-09 的恢复范围、原文、备份与清空结果。 |

## 设置界面

| 章节 | 对应断言 |
| --- | --- |
| 页面与导航 | client（A V2）检查布局声明。P05、P07、P10、P12 验证列表和详情互换、逐层返回、跨标签保留搜索词、清空入口显隐、迟到读取不跳页。 |
| 长期记忆开关 | settings（on/off persist）和 client（switch rechecks）核对持久化及响应丢失。P11 检查未知状态不显示关闭、提交防重、失败回读原值后按原目标重试、回读未知时只重读状态。P05、P07、P09、P10 在关闭时继续管理。 |
| 当前记忆 · 主题与摘要 | memory-store（settings projection）、client（explicit title）检查自定义标题与归属。P05、P06、P08、P18 检查九项顺序、多行引用、仅摘要、仅关联、未知、空白、缺失与不可读，修复后重读。 |
| 当前记忆 · 搜索与键盘 | memory-store（recall search）检查检索和游标。P05、P06、P09、P12、P13 检查组词、去空白、方向键、Enter、Esc、命中标记、部分失败、过期响应、失效游标及历史内容不混入。 |
| 当前记忆 · 阅读与返回 | client（rendering strips、all local linked）检查图片和链接处理。P05、P08、P17、P18 检查标题摘要不重复、只读正文、帮助默认收起、关联笔记、回退目标和滚动值，读后核对原文。 |
| 历史快照 | client（history groups）覆盖本地日期与删除摘要。P07–P09、P14、P15 检查倒序和变更数、历史独立内容、同版本关联、空白和损坏版本，浏览不改库。 |
| 恢复与清空 · 确认内容 | client（unacknowledged）、settings（snapshot actions）检查未确认和非法范围。P07–P10、P15 核对时间、同名路径、空白后果、整库范围、取消、重新勾选与防重复提交。 |
| 恢复与清空 · 执行结果 | integration（real SnapshotStore）核对路由返回。P07–P10、P14 验证忙碌、备份失败和损坏时无误报或误写，重试保留对象，成功后回读当前详情或列表、提示、历史和开关。 |
| 宿主组件、视觉与国际化 | client（组件复用、locale registry）检查组件、词典参数、入口及卸载。P05、P07、P10、P11、P15 在原页面切换中英文，核对用户标题、内容、搜索词、风险提示、操作对象和错误。 |
| 交互复验 | 首次与开关 P05/P11，搜索与返回 P05/P12/P13，列表失败、重试中与空库 P18，局部异常 P06/P14/P18，快照与恢复 P07–P09/P15/P17，永久清空 P10。宿主适配仍需实机检查。 |

## 未覆盖的环境行为

- 页面层使用简化的 Hook、焦点和滚动对象。真实输入法、组件内部键盘行为、弹窗焦点循环、正文选区与复制、外部资源请求、主题切换、窄窗遮挡和对比度需在 Desktop/Web 复验。
- 写入冲突通过同进程事件与可控文件变化复现。真实 DSH 沙箱、跨进程锁、操作系统断电恢复和未发出宿主意图的外部写入不在保证范围内。L3/L4 结果单独记录。
