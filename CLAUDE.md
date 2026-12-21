# 工智策（Cogni-G）· Claude 仓库入口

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

## 协作与验证纪律

- 全程使用简体中文，结论严格以源码与实测退出码为准。
- 严格遵守四轴状态规则（仓库实现/测试、运行时可达、现场验收、发布批准），不得以本地测试通过外推现场验收或正式放行。
- 未经用户明确指令，不自动执行 Git commit / push；不在公开仓库或文档中写入任何内网凭据、私钥或密码。
- 日常验证执行精简门禁 `npm run verify`（约 3–4 分钟）或 `npm run ci:pr`；发版前执行 `npm run test:ui` 与 `npm run verify:release`；改动核心文档后必须通过 `npm run test:docs-truth` 与 `npm run test:doc-links`。

## 核心文档路由

- 项目总览：[README.md](README.md)
- 当前路线与任务状态：[docs/ROADMAP.md](docs/ROADMAP.md)
- 核心产品裁定与安全铁律：[docs/DECISIONS.md](docs/DECISIONS.md)
- 动态基线与版本锁：[docs/CURRENT_BASELINE.md](docs/CURRENT_BASELINE.md)
- 系统架构说明：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 仓库代码与模块导览：[docs/reference/AGENT_REPO_GUIDE.md](docs/reference/AGENT_REPO_GUIDE.md)
- 工艺图谱可视化增强规格：[docs/specs/工艺图谱可视化增强方案.md](docs/specs/工艺图谱可视化增强方案.md)
- 经济模块暂时下线底账：[docs/specs/经济模块暂时下线方案.md](docs/specs/经济模块暂时下线方案.md)
