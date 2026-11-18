# 工智策 · Claude Code 仓库入口

> **动态基线**：[docs/CURRENT_BASELINE.md](docs/CURRENT_BASELINE.md)
>
> **共同工程契约（开工必读）**：[docs/AI_ENGINEERING_CONTRACT.md](docs/AI_ENGINEERING_CONTRACT.md)
>
> **当前活跃战线**：V7.0，唯一任务状态源为 [docs/V7.0/list.md](docs/V7.0/list.md)（全仓审计清零、专业引擎后台复活与装机收口；V6.9 已归档，仍开着的行按 V7.0 list 第 5 节承接；现场与发布边界仍独立待证）

## 强制阅读顺序

在仓库内开始实现、修复、重构或迁移前，必须依次完整阅读：

1. 本文件。
2. [AI 共同工程契约](docs/AI_ENGINEERING_CONTRACT.md)。
3. [当前动态基线](docs/CURRENT_BASELINE.md)。
4. [V7.0 唯一任务状态源](docs/V7.0/list.md)及本任务直接规格（V6.8 裁定 R1–R29、V6.9 裁定 R30–R47 仍有效：[业务调整决策与解决方案](docs/V6.8/业务调整决策与解决方案.md)、[V6.9 归档清单](docs/V6.9/list.md)）。
5. 涉及陌生模块时，再按需阅读[仓库导览](docs/reference/AGENT_REPO_GUIDE.md)。

共同契约保存本项目长期积累的工程纪律；本文件只保留 Claude Code 入口和模型调度规则。发生冲突时按共同契约的“事实来源优先级”裁定，不得用旧交接信息覆盖当前源码和动态基线。

## Claude 模型调度

- Fable / Opus 模式优先负责规划、架构判断、安全审查和最终复核。
- 可独立拆分的实现任务委托给匹配的子代理：代码实现优先 Sonnet，机械编辑和搜索优先 Haiku；每个子代理只承担一个边界明确的任务。
- 琐碎的单文件修改可以由当前模型直接完成。
- 活跃 `list.md` 中的模型建议列与 ⚠/🔴 门槛优先于上述默认分工；模型不匹配时不得硬接。
- 子代理共享工作区时必须声明文件所有权，主模型负责整合、冲突检查和最终门禁。

## Claude Code 协作规则

- 全程使用中文。
- 先读源码和现有测试，再提出或实施修改；不凭历史文档猜当前实现。
- 保留用户及其他执行者的工作区改动，不清理、不覆盖无关差异。
- 用户自行处理 Git commit/push；Claude Code 不自动提交或推送。云端会话例外（2026-09-29 负责人确认）：云端容器用后即回收，只可提交并推送到 `claude/` 前缀分支，不得推送或合并 main；main 由负责人合并；云端推送不等于完成，须经本地完整门禁。
- 只读调查、解释和审查不占任务状态；实现活跃任务时按 `list.md` 先占位、后记录。
- 验证按共同契约分级执行。文档或小范围文案修改不得机械重复完整 `npm run verify`；数据库、安全、鉴权、跨模块和发布收口仍必须跑完整门。
- 超时不等于测试失败；没有取得 exit 0 时不得宣称完整门禁通过。

## 当前工作路由

- V7.0 实现与唯一任务状态源：[docs/V7.0/list.md](docs/V7.0/list.md)
- 全仓十三轮问题台账与三方对账规划：[audit_reports/04_问题台账.md](audit_reports/04_问题台账.md)、[audit_reports/06_对账汇总与修复规划.md](audit_reports/06_对账汇总与修复规划.md)
- V6.9 已归档（历史实现与装机待证边界；R30–R47 裁定仍有效）：[docs/V6.9/list.md](docs/V6.9/list.md)、[docs/V6.8/DCS导出格式兼容性核查-20261015.md](docs/V6.8/DCS导出格式兼容性核查-20261015.md)
- V6.8 已归档（历史实现与外部待证边界；R1–R29 裁定仍有效）：[docs/V6.8/list.md](docs/V6.8/list.md)、[docs/V6.8/业务调整决策与解决方案.md](docs/V6.8/业务调整决策与解决方案.md)
- V6.7 已归档（历史实现、首客验收收据与外部待证边界）：[docs/V6.7/list.md](docs/V6.7/list.md)
- V6.7 问题底账（逐条根因）与全局普查：[docs/V6.7/问题汇总20260912-源码核查底账.md](docs/V6.7/问题汇总20260912-源码核查底账.md)、[docs/V6.7/全局共性缺陷普查-20260912.md](docs/V6.7/全局共性缺陷普查-20260912.md)
- V6.6 已归档（历史实现与外部待证边界）：[docs/V6.6/list.md](docs/V6.6/list.md)
- 工艺图谱可视化增强规格（G1/G2）：[docs/工艺图谱可视化增强方案.md](docs/工艺图谱可视化增强方案.md)
- 经济模块下线底账与开关契约（已交付，拿回经济时读它）：[docs/经济模块暂时下线方案.md](docs/经济模块暂时下线方案.md)
- V6.5 已归档（历史实现与外部待证边界）：[docs/V6.5/list.md](docs/V6.5/list.md)
- V6.5 种子数据实测底账与生成方案：[docs/V6.5/种子数据现状与补全方案.md](docs/V6.5/种子数据现状与补全方案.md)
- V6.4 已归档（历史实现与外部待证边界）：[docs/V6.4/list.md](docs/V6.4/list.md)
- V6.3 已归档（历史实现与外部待证边界）：[docs/V6.3/list.md](docs/V6.3/list.md)
- V6.3 全项目审核事实：[docs/V6.3/工智策全项目审核报告-源码复核版-2026-08-02.md](docs/V6.3/工智策全项目审核报告-源码复核版-2026-08-02.md)
- V6.3 独立复核与增补：[docs/V6.3/审核复核-Claude-2026-08-02.md](docs/V6.3/审核复核-Claude-2026-08-02.md)
- V6.2 已归档（历史实现与外部待证边界）：[docs/V6.2/list.md](docs/V6.2/list.md)
- V6.1 已归档（前置事实与遗留人工确认项）：[docs/V6.1/list.md](docs/V6.1/list.md)
- V6.1 操作手册（用户流程、对象词汇表、模板说明、管理员工具、故障恢复）：[docs/V6.1/操作手册-数据工厂与生产批次闭环.md](docs/V6.1/操作手册-数据工厂与生产批次闭环.md)
- 当前审核事实：[docs/交付文档/工智策全栈审核报告-源码复核版-2026-07-28.md](docs/交付文档/工智策全栈审核报告-源码复核版-2026-07-28.md)
- 当前整改计划：[docs/交付文档/工智策分阶段整改计划-2026-07-28.md](docs/交付文档/工智策分阶段整改计划-2026-07-28.md)
- 架构、关键文件、数据库和 IPC 导航：[docs/reference/AGENT_REPO_GUIDE.md](docs/reference/AGENT_REPO_GUIDE.md)

## 维护规则

- 动态版本、端口、迁移 head、测试计数只更新 `docs/CURRENT_BASELINE.md`。
- 跨 Claude/Codex 的共同约束只更新 `docs/AI_ENGINEERING_CONTRACT.md`。
- Claude 专属模型调度才写入本文件。
- 不在本文件复制源码行数、IPC 数量、数据库全表清单或历史完成记录。
- 修改本文件、`AGENTS.md` 或共同契约后运行 `npm run test:docs-truth`。
