# 工智策（Cogni-G）· Codex 仓库入口

> **动态基线**：[docs/CURRENT_BASELINE.md](docs/CURRENT_BASELINE.md)
>
> **共同工程契约（开工必读）**：[docs/AI_ENGINEERING_CONTRACT.md](docs/AI_ENGINEERING_CONTRACT.md)
>
> **当前路线与唯一任务状态源**：[docs/ROADMAP.md](docs/ROADMAP.md)（`v1.0.0` 商业初版基线；历史阶段记录保留于 Git 标签 `archive/pre-v1.0.0`）

## 强制阅读顺序

在仓库内开始实现、修复、重构或迁移前，必须依次阅读：

1. 本文件。
2. [AI 共同工程契约](docs/AI_ENGINEERING_CONTRACT.md)。
3. [当前动态基线](docs/CURRENT_BASELINE.md)。
4. [产品路线图与唯一任务状态源](docs/ROADMAP.md) 及 [核心产品裁定与安全铁律](docs/DECISIONS.md)。
5. 涉及陌生模块时，按需阅读 [系统架构说明](docs/ARCHITECTURE.md) 与 [仓库导览](docs/reference/AGENT_REPO_GUIDE.md)。

发生冲突时按共同契约的“事实来源优先级”裁定，不得用历史猜测覆盖当前源码和动态基线。

## Codex 协作规则

- 全程使用简体中文。
- 先读源码和现有测试，再提出或实施修改；不凭记忆猜实现。
- 保留用户及其他执行者的工作区改动，不清理、不覆盖无关差异。
- 未经用户明确要求，不自动执行 Git commit / push。
- 验证按两级门禁执行：日常提交跑 `npm run verify`（约 3–4 分钟）或 `npm run ci:pr`；发版前跑 `npm run test:ui` 与 `npm run verify:release`；修改本文件、`CLAUDE.md` 或核心文档后运行 `npm run test:docs-truth` 与 `npm run test:doc-links`。
- 超时不等于测试失败；没有取得数字 `exit 0` 时不得宣称门禁通过。

## 核心文档路由

- 项目总览：[README.md](README.md)
- 当前路线与任务状态：[docs/ROADMAP.md](docs/ROADMAP.md)
- 核心产品裁定与安全铁律：[docs/DECISIONS.md](docs/DECISIONS.md)
- 动态基线与版本锁：[docs/CURRENT_BASELINE.md](docs/CURRENT_BASELINE.md)
- 系统架构说明：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 仓库代码与模块导览：[docs/reference/AGENT_REPO_GUIDE.md](docs/reference/AGENT_REPO_GUIDE.md)
- 工艺图谱可视化增强规格：[docs/specs/工艺图谱可视化增强方案.md](docs/specs/工艺图谱可视化增强方案.md)
- 经济模块暂时下线底账：[docs/specs/经济模块暂时下线方案.md](docs/specs/经济模块暂时下线方案.md)
