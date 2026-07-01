# 工智策 · 系统功能脑图（面向使用者）

> 一张图看懂：每个菜单模块是做什么的 + 系统整体是怎么工作的。

<!-- fig:system-mindmap -->
```mermaid
flowchart LR
  %% ================= 系统主流程（闭环） =================
  subgraph FLOW["🔄 系统是怎么工作的 · 主流程闭环"]
    direction LR
    S1["① 建工艺图谱<br/>画出装置流程"]
    S2["② 建任务 + 录数据<br/>原料 / 工艺 / 质量"]
    S3["③ 一键 AI 分析<br/>本地预测 → 规则拦截 → 脱敏问大模型 → 还原 → 再拦截"]
    S4["④ 专家审核<br/>采纳 / 驳回"]
    S5["⑤ 执行并反馈<br/>记录实际效果"]
    S6["⑥ 沉淀经验 + 模型再训练"]
    S1 --> S2 --> S3 --> S4 --> S5 --> S6
    S6 -.越用越准.-> S3
  end

  %% ================= 菜单模块各管什么 =================
  ROOT(("工智策<br/>化工工艺智能决策"))
  ROOT -.整体怎么跑.-> FLOW

  ROOT --> A["业务分析"]
  ROOT --> B["数据管理"]
  ROOT --> C["经验沉淀"]
  ROOT --> D["AI 与数据安全"]
  ROOT --> E["系统维护"]

  A --> A1["任务中心<br/>日常主入口：建任务·录数据·发起分析·看结果·归档"]
  A --> A2["工艺图谱<br/>画装置流程图、给测点绑数据 —— 分析的前提"]
  A --> A3["决策分析中心<br/>看 AI 建议与依据，专家采纳或驳回"]
  A --> A4["反馈结果中心<br/>记录建议执行后的实际效果、标黄金批次对照"]
  A --> A5["规则中心<br/>设工艺约束与安全极值，给 AI 建议划红线"]

  B --> B1["数据网关<br/>导入历史数据/化验报告，识别稳态工况、找相似工况"]

  C --> C1["经验中心<br/>沉淀专家经验，供 AI 参考"]
  C --> C2["案例复盘<br/>把任务整理成案例、标优秀案例"]

  D --> D1["提示词中心<br/>管理问大模型的模板与版本、比效果"]
  D --> D2["审计 / 脱敏中心<br/>保密总控台：脱敏规则·外发审计·隐私度量"]
  D --> D3["ML 监控<br/>训练本地模型、看版本/漂移/因果/参数寻优"]

  E --> E1["备份恢复<br/>加密备份与恢复全部数据"]
  E --> E2["系统设置<br/>配模型·运行模式（云/本地/混合）·行业包·沙箱·许可证·用户"]

  %% ============ 后台硬核技术（让使用者看见看不见的功夫）============
  A3 --> A3T["⚙ AI 分析链路用到的技术<br/>六层数据包 · 本地 XGBoost 预测 + SHAP 可解释<br/>规则双向拦截（预测值 / 还原值两道闸）<br/>三模式路由 云/本地/混合 · TrustScore 自动升级<br/>两段式诊断 · LLM 工具回路 单位换算/物料衡算/统计<br/>反哺飞轮 RAG / Few-Shot / SFT / DPO"]

  A5 --> A5T["⚙ 拦截机制<br/>工艺约束 + 绝对物理极值<br/>预测前 / 还原后 两道规则闸"]

  D2 --> D2T["⚙ 脱敏与隐私技术<br/>四级脱敏 P0屏蔽 / P1扰动 / P2仿射·Buckingham-π 无量纲化 / P3直传<br/>差分隐私 DP 预算 · k-匿名 · 组合重识别风险评分<br/>HMAC 稳定伪名 · FPE 格式保留加密<br/>金丝雀出境拦截 · 图拓扑感知脱敏 YAML蜕变 + Zod还原"]

  D3 --> D3T["⚙ 模型与算法<br/>XGBoost 预测 + SHAP 解释 · OOD 异常检测 IsolationForest<br/>不确定性分解 认知/偶然 · PLS / MSPC 多元统计过程控制<br/>贝叶斯 DAG PC算法 + BBN 因果 · SINDy 符号回归机理发现<br/>GP 贝叶斯优化 主动采样 · 灰箱混合建模 · 单调约束 · 链式多目标<br/>K-Means 分群 · EWMA 偏差滚动校正 · SLSQP 物理反推 · Pareto 多目标"]

  B1 --> B1T["⚙ 数据处理技术<br/>稳态工况自动识别 · 多速率时滞对齐<br/>MASS 相似工况检索 · DVR 物料平衡衡算"]

  ROOT --> SEC["🔒 全局安全底座（贯穿全程）<br/>Ed25519 许可证签名 · AES-256-GCM 加密落盘 safeStorage<br/>Argon2id 口令 · 审计哈希链防篡改<br/>Capability Token 二次验证 · 认证网关 · 限流"]

  %% 配色：主流程暖色，模块冷色，后台技术绿色
  classDef flow fill:#FFF3E0,stroke:#E08A2E,color:#5A3A12;
  classDef menu fill:#E8EEFB,stroke:#3B6FD4,color:#1A2E5A;
  classDef leaf fill:#F5F7FD,stroke:#8AA0CC,color:#22324F;
  classDef tech fill:#E6F6EC,stroke:#2E9E5B,color:#14502C;
  classDef sec  fill:#FBEAEA,stroke:#C0392B,color:#5A1A14;
  class S1,S2,S3,S4,S5,S6 flow;
  class A,B,C,D,E menu;
  class A1,A2,A3,A4,A5,B1,C1,C2,D1,D2,D3,E1,E2 leaf;
  class A3T,A5T,D2T,D3T,B1T tech;
  class SEC sec;
```
