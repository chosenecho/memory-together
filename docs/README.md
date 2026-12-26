# 一起记忆 · 文档导航

**DSH 0.4 草案**　新用户首次使用记忆 · [需求与待办](PRD.md#dsh-04-需求草案) · [架构评估](architecture.md#dsh-04-架构草案)。不计入一期验收。

[安装与使用](../README.md) · [开发约定](../AGENTS.md) · [发布清单](../RELEASING.md)

## 按任务查现行文档

| 任务 | 先看什么 |
| --- | --- |
| 判断应保存什么、怎样纠正，核对用户关闭记忆后的行为 | [产品需求](PRD.md)界定长期记忆的范围与用户控制。模型实际收到的指引见 [guidance.md](../guidance.md)。 |
| 排查目录、摘要、检索、授权或恢复异常 | [架构设计](architecture.md)说明运行时、文件与快照的职责。复现时分别核对文件、索引与回读内容。 |
| 修改设置、查找、恢复或清空操作 | [界面规范](ui-design.md)说明入口、状态、确认与反馈。 |
| 找到具体断言、复现旧故障 | [覆盖清单](coverage.md)按需求和交互定位用例，标出宿主替身能验证的范围。 |
| 判断本次修改能否交付 | 按[测试规范](testing.md)运行 `npm run regression`，检查未通过项、跳过原因与[基线](../tests/regression/baseline.json)差异。 |

源码仓保留完整资料。安装包内的设计文档只包含需求、架构、界面与测试规范，实际清单见 [package.json](../package.json)。

## 历史资料

- [最初的产品设计](product-design.md)、[内部契约](architecture-contract.md)和[分阶段实现方案](implementation-plan.md)记录早期取舍。
- [开发计划](development-plan.md)保留当时的任务和验收安排。[第五阶段验收](acceptance-phase5.md)针对 0.1.0。
- [自主维护摘要草案](flexible-summaries-draft.md)记录 0.3.0 的设计过程。当前规则见上方需求和架构。
