# AI 开发约定

先读 [产品需求](docs/PRD.md)、[架构设计](docs/architecture.md)、[界面规范](docs/ui-design.md)、[测试与验收](docs/testing.md)和[开发计划](docs/development-plan.md)。`docs/product-design.md`、`docs/architecture-contract.md`、`docs/implementation-plan.md` 等旧稿仅供追溯。

- 只完成用户要求及其必要配套修改，不扩大长期记忆插件的职责或功能范围。
- AI 使用 DSH 原生文件工具维护记忆，不注册专用记忆工具。提示词使用精简英文，程序不替代模型判断应记住什么。
- 记忆只记录当时有依据的信息，不保存原话、来源或证据字段。快照用于防止误删，不等同于证据或操作审计。
- 保持每仓独立。不得依赖或调用其他一起试试插件的代码、测试、工具、事件、数据或构建制品。
- 修改后运行 `npm run check`、`npm test` 和受影响场景。宿主测试在仓内运行 `python -B testkit/tt.py test --level L3`，使用隔离 `DSH_HOME`、工作区和虚构资料。
- 真实模型验收遵循 `docs/testing.md`。模拟结果不能代替真实结果，未触发项记为 `UNVERIFIED`。
