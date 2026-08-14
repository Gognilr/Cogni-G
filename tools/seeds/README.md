# 针状焦种子数据重建工具（tools/seeds，已退役）

> **V6.5 S2 退役声明（2026-08-14）**：本目录下的历史 Python 脚本不再是可执行种子入口。它们直接连接 SQLite，已经与 v90 schema 和服务层证据不变量脱节；任何继续运行都会重新引入工艺归属、稳态窗关联、血缘快照和反馈分级缺陷。请勿再对活动库执行。

唯一受支持入口：

```text
electron --no-sandbox dist/tools/seed-factory/cli.js --scenario needle-coke --span-days 1095 --seed 76543210
```

该入口由 `src/tools/seed-factory/` 的 TypeScript 服务编译得到，生成过程受演示运行模式门控制，后续 V6.5 数据工厂与业务链均从这里进入。`--dry-run` 只解析参数和生成计划，不初始化数据库、不写文件、不写库。

本轮不直接删除旧文件；交付给负责人执行的 `git rm` 清单见 [`GIT-RM-LIST.txt`](GIT-RM-LIST.txt)。

> 用途：开发/功能测试用的一次性种子脚本。**不是**应用启动时的自动 seed（`src/services/seed-data.ts` 才是），
> 这里是按需手动跑、用于把"分析任务 + ML 监控中心 + 数据导入中心"灌成可测试的满数据态。
> ⚠ 仅供功能测试，数据非生产用。

## 背景

2026-06-28 因进程被强杀导致数据库损坏；schema/字典/图谱已恢复，但任务数据链全空（仅剩 45 条空壳）。
2026-06-29 按**已恢复库的真实结构**重写种子脚本（旧的 `seed_needle_coke_tasks.py`/`seed_ml_bigdata.py` 用了
大写字段码等旧 schema，已作废删除）。

## 数据来源（非杜撰）

- **结构**对齐当前库 `process_defs`/`cp_graph_*`/`field_dictionary`（`process_code=needle_coke`）：
  - 区域 PREP 原料预处理 → COKE 延迟焦化(加热炉 H-101/102 + 焦炭塔 DC-101/102/103) → FRAC 分馏稳定(C-101/V-101) → CALC 煅烧成型(回转窑 K-201)
  - 8 工段 / 12 单元 / **30 个字段**（小写蛇形真实码：`h101_outlet_temp`/`dc101_top_pressure`/`calcination_temp`/`prod_needle_coke_cte`/`rm_fcc_slurry_ccr`…）
  - 字段→单元绑定取自 `cp_graph_node_metrics` 权威绑定
- **数值**锚定 `field_dictionary` 安全区间 + 公开油系针状焦实践：
  真密度≈2.14–2.15 g/cm³、CTE≈0.9（超高功率级 ≤1.0）、硫≈0.4%、灰分≈0.08%、晶粒 Lc≈32nm；
  炉出口≈500℃、焦炭塔低压≈0.18MPa、煅烧≈1400℃、循环比≈1.1。

## 脚本与运行顺序

数据库默认取 `userData/chemical-decision.db`（即 `%APPDATA%/chemical-process-decision-client/chemical-decision.db`），
可用环境变量 `SEED_DB` 覆盖。

```bash
# 0) 先退出 Electron 应用（避免 SQLite 写冲突）并备份
cp "%APPDATA%/chemical-process-decision-client/chemical-decision.db" chemical-decision.db.bak

# 1) 重建 350 条针状焦任务（300 归档 + 50 均匀分布于其余 12 个生命周期状态）+ 完整六层
PYTHONUTF8=1 python tools/seeds/rebuild_needle_coke_tasks.py

# 2) 补齐 ML 监控中心 + 数据导入中心业务链（依赖步骤 1 的归档任务）
PYTHONUTF8=1 python tools/seeds/rebuild_ml_import_center.py
```

> `PYTHONUTF8=1` 必加（GBK 控制台会因中文输出报 UnicodeEncodeError）。脚本结束自带完整性/外键校验；
> 两个脚本均先清空对应表再插入，**幂等可复跑**。

## rebuild_needle_coke_tasks.py 产出

| 项 | 量 | 说明 |
|----|----|------|
| analysis_tasks | 350 | 300 archived + 50 均匀分布于 12 个非归档状态 |
| analysis_tasks_archive | 300 | 含 ML 训练用 `feature_context` 快照 |
| 六层数据 | 区域 1400 / 工段 2800 / 单元 4200 / 原料 2100 / 工艺 4900 / 中间 1400 / 成品 2100 | 按 `field_category` 路由 |
| 超标批次 | ~63 | CTE/真密度/硫/晶粒越目标，供复盘与 ML 负样本 |

清空范围（全部任务相关表，含归档/建议/复盘/反馈/语料）见脚本 `WIPE` 列表。

## rebuild_ml_import_center.py 产出

| 模块 | 表 | 量 |
|------|----|----|
| 贝叶斯 DAG（解锁需 ≥200 驳回） | recommendations | ~936（驳回 ~322 → 已解锁） |
| 样本分层 | execution_feedbacks | ~316（A/B/C，权重 1.0/0.5/2.0） |
| ML 预测 | ml_prediction_results | ~328（预测+SHAP+异常+TrustScore+OOD+PSI） |
| 因果边 | causal_edges | 15（针状焦真实因果） |
| 特征谱系 / 工况分群 / 预测偏差 | feature_lineage / cp_cluster_labels / pred_bias_state | 33 / 300 / 5 |
| 反哺语料 | distillation_corpus | 33（RAG/Few-Shot/SFT/DPO，部分已验证） |
| 数据导入中心 | historian_tag_mappings / historian_import_batches+samples / steady_state_windows / quality_lag_configs / label_pairings / operation_cycles+features | 14 / 3批次675样本 / 3窗 / 5 / 4 / 9+9 |

> 导入中心保留了 `seed-data.ts` 的演示批次/稳态窗（幂等标记不破坏），故总批次/窗为 4。

## 注意

- **训练状态 / 训练版本历史 / clusterInfo** 由 Python ML 服务(8765)实时产出，DB 灌不了；
  需在 ML 监控页点一次"从归档任务训练"（300 条归档已带 `feature_context`，可直接训练）。
- 库内并存 alkylation 工艺（`alk-*` 节点），种子只动 `needle_coke`，勿误删。
