# 工智策 CogniPlant 生产级落地改造——开发任务清单 V6.0

## 一、使用说明

本文档用于将《工智策 CogniPlant 生产级落地改造方案 V6.0》拆解为可执行研发任务。

永久边界：本产品仅在单机本地处理人工导入的离线文件，禁止开发 DCS、PLC、SCADA、Historian、LIMS、MES、ERP 的网络连接、实时订阅、轮询、回写或控制接口。`PRODUCTION` 表示正式证据模式，不表示在线生产环境。核心业务必须断网可用；用户主动配置的大模型服务仅为可选非核心通道，不得成为正式数值结论或证据门的依赖。

任务优先级定义：

- **P0**：不完成则禁止进入生产试点。
- **P1**：生产试点核心能力。
- **P2**：试点稳定后增强。
- **P3**：未来扩展能力。

任务状态建议：

`TODO → IN_PROGRESS → REVIEW → VERIFIED → DONE`

每项任务必须具备：

1. 明确输入；
2. 明确输出；
3. 明确失败处理；
4. 明确验收标准；
5. 自动化测试；
6. 审计留痕。

---

# 二、工作流 A：生产模式与演示模式彻底隔离

## A-01【P0】新增运行模式

### 目标
建立：

- `DEMO`
- `DEVELOPMENT`
- `PRODUCTION`

三种运行模式。

### 开发内容
新增统一 Runtime Mode Service。

### 规则
生产模式：

- 禁止自动加载 Demo Seed；
- 禁止 `valueKind=ASSUMED` 数据进入正式分析；
- 禁止测试模型被激活为 `active` 或获得 `Qualified` 资格；
- 禁止未知来源数据参与正式经济核算；
- 禁止降级后继续生成“正式建议”。

### 验收
生产模式数据库中不得出现来源为 demo 的正式生产批次。

---

## A-02【P0】生产模式醒目标识

所有页面顶部显示当前运行模式。

正式证据模式显示：

`正式数据 / Production Evidence`

演示模式显示：

`演示环境 / Demo`

避免用户误将演示数据当作真实数据。

---

# 三、工作流 B：工业数据统一对象

## B-01【P0】定义 IndustrialDataPoint

统一定义数据对象：

```ts
interface IndustrialDataPoint {
  value: number | string | null;
  unit: string | null;
  timestamp: string;
  sourceSystem: string;
  sourceTag?: string;
  sourceRecordId?: string;
  batchId?: string;
  equipmentId?: string;
  valueKind: 'OBSERVED' | 'CALCULATED' | 'PREDICTED' | 'SIMULATED' | 'RECOMMENDED' | 'ASSUMED';
  acquisitionSource: 'FILE' | 'MANUAL' | 'INTERNAL';
  verificationStatus: 'UNVERIFIED' | 'VERIFIED' | 'APPROVED';
  qualityGrade: 'A' | 'B' | 'C' | 'BLOCKED';
  qualityCode?: string;
  originalValue?: unknown;
  transformationHistory: TransformationStep[];
  version: number;
}
```

## B-02【P0】建立正交数据语义

不得把事实性质、采集来源、人工核验和质量等级混在单一 `DataClass` 中。分别使用 `valueKind`、`acquisitionSource`、`verificationStatus`、`qualityGrade`；正式化验由 `sourceSystem=LIMS_FILE_EXPORT` 表达，数据协调记录在 transformation history 中。

## B-03【P0】上下文构建器强制带来源

修改 TaskContextBuilder。

任何字段进入分析上下文时必须带：

- 来源；
- 数值性质、采集来源和核验状态；
- 时间；
- 质量等级；
- 变换历史。

缺失来源时：

- 生产模式：Blocked；
- 研发模式：允许但标记 Unknown。

---

# 四、工作流 C：数据血缘服务

## C-01【P0】开发 data-provenance-service.ts

### 功能
追踪：

`原始数据 → 清洗 → 单位转换 → 聚合 → 批次绑定 → 模型输入 → 预测 → 建议`

### 核心接口

```ts
recordOrigin()
recordTransformation()
recordConsumption()
traceBack()
traceForward()
```

## C-02【P0】前端数据血缘抽屉

在任务数据编辑器、决策中心、经济中心支持点击任意数据查看：

- 原始来源；
- 变换过程；
- 时间；
- 操作人；
- 使用过该数据的任务；
- 产生的预测与建议。

## C-03【P1】血缘影响分析

修改一条数据后显示：

> 哪些模型运行、经济结果、决策结论会受到影响。

---

# 五、工作流 D：工业语义模型

## D-01【P0】变量类别

新增：

```text
Quantity
Flow
Property
State
Quality
Energy
Price
Economic
Derived
```

## D-02【P0】变量角色

新增：

```text
MV
CV
DV
SV
QV
MVL
EV
DERIVED
```

## D-03【P0】变量元数据管理

扩展现有 `field_dictionary` 作为字段元数据唯一真相源；`cp_graph_node_metrics` 只保存节点—字段绑定，不复制元数据。每个工艺变量必须维护：

- 业务名称；
- 技术代号；
- 变量类型；
- 变量角色；
- 维度；
- 标准单位；
- 允许单位；
- 是否可操纵；
- 是否可进入模型；
- 是否可进入经济计算；
- 工业上下限；
- 设计上下限；
- 默认质量规则。

具体文件来源、源系统声明和源记录定位属于逐次导入血缘，不写入字段字典。

## D-04【P1】工艺组态中心升级

字段字典编辑器维护上述元数据；节点指标编辑器仅选择全局唯一 `field_code` 并只读展示摘要。

只有 MV 可被优化器作为决策变量。

---

# 六、工作流 E：单位与量纲引擎

## E-01【P0】开发 industrial-quantity-service.ts

### 功能
负责：

- 量纲识别；
- 单位兼容性；
- 单位转换；
- 转换路径；
- 非法运算阻断。

实现必须复用现有 `units`、`unit_conversions`、`field_type_dimensions` 和 `field_dictionary.unit`，不得再建立平行单位主表。

## E-02【P0】经济计算量纲门

以下必须支持：

```text
t × 元/t
kg × 元/kg
Nm3 × 元/Nm3
kWh × 元/kWh
```

以下直接阻断：

```text
℃ × 元/kWh
g/cm3 × 元/t
MJ/Nm3 × 元/Nm3
```

## E-03【P0】禁止“不可换算按0计”

删除所有自动归零逻辑。

替换为：

```text
ECON_CALC_BLOCKED
```

并列出缺失字段、错误字段和修复建议。

## E-04【P1】转换公式注册表

支持：

- 体积 + 密度 → 质量；
- 流量积分 → 数量；
- 热值 × 燃料量 → 能量。

所有转换公式版本化。

---

# 七、工作流 F：生产批次主线

## F-01【P0】新增 Production Batch Domain

首版只建设 `production_batches`、`material_lots`、`batch_material_links`、`batch_process_windows` 和任务关联，复用现有任务原料/工艺/产品值表；设备运行、化验、产品输出和能耗专表在真实数据证明必要前不得提前建设。

业务定义：

- 原料批次；
- 掺混批次；
- 装置运行批次；
- 产品批次。

## F-02【P0】开发 batch-lineage-service.ts

建立：

`原料 → 装置 → 中间产品 → 最终产品`

关系。

## F-03【P0】任务绑定真实批次

生产模式任务必须绑定 Production Batch。

不允许完全脱离真实批次创建“正式生产任务”。

## F-04【P1】批次中心页面

支持：

- 批次列表；
- 原料来源；
- 工艺时间窗；
- 化验；
- 产品；
- 能源；
- 经济；
- 关联任务；
- 关联建议。

## F-05【P1】任务一键从批次创建

用户选择批次后：

自动加载真实数据。

禁止重复手工录入已有生产事实。

---

# 八、工作流 G：离线数据导入与时间对齐

## G-01【P0】过程历史文件适配器

统一：

```ts
parseLocalFile()
validateSchema()
mapFields()
extractTimeRange()
getImportedQuality()
```

只允许使用：

- CSV Adapter；
- Excel Adapter；
- JSON Adapter（可选）。

禁止提供企业 Historian API、网络地址、账号凭据、实时查询或后台轮询配置。每次导入必须复用 `historian_import_batches` 记录文件 SHA-256、导入人、时间范围、行数和处理状态。

## G-02【P1】LIMS 化验导出文件适配器

实现正式化验报告的离线文件导入，不连接 LIMS API。

必须保留：

- 样品号；
- 采样时间；
- 检测时间；
- 审核状态；
- 检测方法。

## G-03【P1】MES/ERP 导出文件适配器

试点阶段至少支持：

- 原料批次；
- 采购价格；
- 产品产量；
- 产品结算价格。

所有数据均由用户选择本地文件导入；禁止配置 MES/ERP 网络端点或自动同步任务。

## G-04【P0】开发 batch-alignment-service.ts

解决：

- 离线导入的过程历史时间窗；
- 原料批次；
- 化验时滞；
- 产品批次

之间的对齐关系。

---

# 九、工作流 H：数据质量门

## H-01【P0】开发 data-quality-gate-service.ts

检查：

- 完整性；
- 时间一致性；
- 数值范围；
- 变化率；
- 仪表质量码；
- 校准状态；
- 单位；
- 物料平衡。

## H-02【P0】数据质量评级

输出：

```text
A
B
C
D
```

## H-03【P0】训练数据准入

默认规则：

- A：允许；
- B：专家批准后允许；
- C：禁止正式训练；
- D：完全禁止。

## H-04【P1】数据质量看板

展示：

- 数据完整率；
- 异常点；
- 失效仪表；
- 缺失化验；
- 批次等级分布。

---

# 十、工作流 I：数据协调与物料平衡

## I-01【P1】开发 data-reconciliation-service.ts

支持：

- 物料平衡约束；
- 测量误差权重；
- 协调值计算；
- 残差；
- 异常测点定位。

## I-02【P1】装置平衡规则配置

每套装置独立配置：

- 输入物流；
- 输出物流；
- 库存项；
- 合理损耗；
- 允许偏差。

## I-03【P1】训练前物料平衡检查

批次未达到要求：

不得进入 A 级训练池。

---

# 十一、工作流 J：经济计算生产化

## J-01【P0】Actual/Estimated/Scenario 三账分离

所有经济结果强制标记：

```text
ACTUAL
ESTIMATED
SCENARIO
```

## J-02【P0】批次实际经济核算

支持：

- 原料成本；
- 能源成本；
- 氢气成本；
- 蒸汽；
- 辅料；
- 产品收入；
- 副产品收入；
- 边际贡献。

## J-03【P0】经济结果来源追溯

任何一项成本必须能点开查看：

- 数量来源；
- 单价来源；
- 计算公式；
- 时间；
- 账套版本。

## J-04【P1】最高采购价反推

在批次真实经济模型基础上新增：

`Break-even Purchase Price`

并支持目标利润率。

---

# 十二、工作流 K：模型生产资格

## K-01【P0】模型生命周期

复用 `ml_model_registry.status`，不得建立第二套注册状态机：

```text
candidate  → Development
validated  → 技术验证完成
approved   → 人工批准
active     → 当前正式证据模式模型
retired    → 已退役
```

`Qualified/Suspended` 由资格记录表达，`Shadow` 作为验证类型表达。

## K-02【P0】开发 model-qualification-service.ts

负责：

- 数据资格；
- 时间外验证；
- 批次外验证；
- OOD；
- 工程精度；
- Shadow 结果。

增加 Data Readiness Gate：真实独立批次、时间跨度、原料/工况覆盖和目标标签未达到预声明门槛时，只允许形成“工程完成”状态，模型不得获得正式资格。

## K-03【P0】生产建议模型门

只有注册表状态为 `approved` 或 `active`，且资格记录为：

`Qualified`

模型允许进入正式建议链。

## K-04【P2】Champion/Challenger

正式模型：

Champion。

候选模型：

Challenger。

仅在真实独立批次达到 Data Readiness Gate 后启用自动比较，替换必须人工批准；当前无生产数据阶段不作为 V6 工程完成条件。

## K-05【P1】模型卡升级

新增：

- 训练批次数；
- 验证批次数；
- 数据时间；
- 原料范围；
- 工况范围；
- 工程误差；
- OOD 覆盖率；
- 最近漂移。

---

# 十三、工作流 L：OOD 与工业适用域

## L-01【P0】正式推理强制 OOD

任何生产推理必须先检查 OOD。

## L-02【P0】OOD 分级

```text
IN_DOMAIN
NEAR_BOUNDARY
OUT_OF_DOMAIN
```

## L-03【P0】OUT_OF_DOMAIN 阻断

不得给出正式工艺调整建议。

允许：

- 提示需要实验；
- 建议在系统外开展 DOE 或小试；
- 推荐专家复核。

---

# 十四、工作流 M：预测—执行—结果闭环

## M-01【P0】开发 prediction-observation-service.ts

记录：

- 预测；
- 实际；
- 偏差；
- 模型版本。

## M-02【P0】开发 recommendation-effectiveness-service.ts

记录：

- 调整前；
- 系统建议；
- 工程师批准值；
- 实际执行值；
- 最终结果；
- 实际收益；
- 副作用。

## M-03【P1】反馈中心升级

增加：

- 预测误差；
- 执行偏差；
- 收益兑现率；
- 建议成功率。

---

# 十五、工作流 N：生产证据门

## N-01【P0】开发 production-evidence-gate-service.ts

检查：

- 数据等级；
- 模型资格；
- OOD；
- 规则；
- 安全边界；
- 可操纵变量；
- 经济计算状态。

## N-02【P0】正式证据状态

```text
Qualified
Conditional
Experimental
Blocked
```

## N-03【P0】Blocked 行为

Blocked 时：

- 不生成正式建议；
- 不允许提交生产审批；
- 明确列出阻断原因。

---

# 十六、工作流 O：大模型权限收紧

## O-01【P0】LLM 输出分类

```text
EXPLANATION
HYPOTHESIS
SUMMARY
REPORT
```

## O-02【P0】禁止 LLM 生成生产事实

发现模型输出包含：

- 自造工艺值；
- 自造化验值；
- 自造成本；
- 自造正式设定值；

必须过滤并标记。

## O-03【P1】解释引用证据链

大模型解释必须引用：

- 数据来源；
- 模型结果；
- 规则命中；
- 相似批次。

---

# 十七、工作流 P：生产试点

## P-01【P0】建立针状焦试点数据集

至少整理：

- 真实原料批次；
- DCS/Historian 历史导出文件及导入回执；
- 中间化验；
- 产品化验；
- 能耗；
- 实际经济。

## P-02【P0】历史盲测

要求模型在不知道最终结果的前提下预测。

## P-03【P1】Offline Shadow Validation

按生产时间顺序连续导入并盲测：

- ≥30 个独立批次；
- 或 ≥3 个月。

不得实时连接生产系统；最终结果在预测完成后通过另一份离线文件导入并解锁比较。

## P-04【P1】Offline Advisory

系统只生成本地建议报告；建议必须人工批准，并由人员在系统外决定和执行。系统不得回写生产系统。

## P-05【P2】External Controlled Trial 记录

仅允许低风险建议。试验在系统外按企业现行制度执行，工智策不管理 DOE 战役、样品流转或实验室流程。

必须完成：

- 工艺审批；
- 规则检查；
- 安全评估；
- 必要时由企业既有 MOC 流程线下审批；
- 实际执行值和最终结果通过离线文件导入或授权人工录入。

---

# 十八、工作流 Q：非核心模块退役与离线边界收口

## Q-01【P0】退役安全合规中心

删除独立菜单、页面、路由、HAZOP/MOC 工作台、IPC、preload API、专属演示种子和报告入口。只移除 `hazop.edit`、`moc.edit` 能力及对应通道；保留 Capability Token 基础设施、`industrialLimits.edit`、规则/模型/设置/备份等高危门禁。SOP 作为案例复盘中的知识与证据资产继续保留，不再归属独立安全合规中心。

## Q-02【P0】退役实验设计中心

删除独立菜单、页面、DOE/实验记录/样品/训练工作台、IPC、preload API、许可证功能键、放大接力和驾驶舱卡片，并只移除 `doe.edit`、`experiment.edit`、`experiment.train`。OUT_OF_DOMAIN 仅输出“建议开展线下 DOE/小试/专家复核”，不在系统内管理实验生命周期。

退役前必须完成两项核心解耦：

1. 将实验专属 `training_staging_items/experiment_training_jobs` 解耦为通用 `model_training_candidates/model_training_runs`，并把 `ml_model_registry.training_job_id` 改为通用训练证据关系，迁移并核对现有模型注册记录；
2. 删除 `scaleup-service` 对 `experiment_records` 的硬查询，研发放大只从任务上下文、放大项目基线或用户导入的线下试验结果读取数据。

## Q-03【P0】数据库退役迁移

项目尚未进入生产环境且无 DOE、HAZOP、MOC、实验记录生产数据。使用当前 migration head + 1 的独立事务迁移：先建立通用模型训练证据结构并重建模型注册外键，再删除专属表、索引和外键引用。不得修改已发布历史迁移，不得删除共享的规则、审计、SOP、模型、任务或图谱表。清理演示数据后，待删除表必须全部为空；任何非零行或外键核对不一致均阻断迁移。

## Q-04【P0】单机离线架构守卫

新增源码与依赖扫描：禁止生产代码出现工业系统网络客户端、DCS/PLC/SCADA 写入、Historian/LIMS/MES/ERP 在线 Adapter、实时订阅和后台同步任务。允许的“连接测试”仅限用户主动配置的大模型服务或本机 ML 服务，不得扩展为工业控制系统接入。

退役依赖扫描必须覆盖启动注册、Dashboard、研发放大、模型注册、Demo 装载/清理、实体访问守卫、引用完整性、运行清单、系统搜索、报告、迁移必备表检查和自动化测试；不得只删菜单与页面。

---

# 十九、研发优先顺序

不得把全部 P0 并行铺开。按以下波次依次施工；上一波次的验收门未通过，下一波次不得标记开工。

## Wave 0：边界收口

```text
Q → A
```

先退役偏离核心的中心、清除工业在线能力，再完成 Demo/Test/Production Evidence 隔离。验收：退役残留为 0、核心安全门不减弱、断网核心流程可启动。

## Wave 1：数据可信底座

```text
B → C → D → E → H
```

建立统一数据对象、来源血缘、工业语义、单位量纲和数据质量门。验收：关键事实 100% 可追溯，未知量纲和低质量数据不能形成正式结论。

## Wave 2：离线批次事实链

```text
G → F → I
```

建立生产批次、离线文件导入/时间对齐和数据协调。验收：原料—过程—产品可按批次复核，文件导入可重放且不连接任何工业系统。

## Wave 3：确定性经济闭环

```text
J
```

先让 Actual/Estimated/Scenario 三账分离并可复算，再进入模型价值证明。验收：任意金额可反查数量、单价、单位、公式和数据来源。

## Wave 4：模型与正式证据门

```text
K → L → O → N
```

建立模型资格、OOD、LLM 权限边界和正式证据门。验收：未经资格认证、超适用域或证据不足的结果只能降级或阻断。

## Wave 5：结果回录与离线试点

```text
M → P
```

完成预测—建议—系统外执行—实际结果回录，并开展离线历史盲测、Offline Shadow Validation 和 Offline Advisory。验收：用可追溯真实结果证明建议有效性，不以页面完成度代替业务证据。

---

# 二十、建议里程碑

## M1：系统能判断数据身份和可信程度
完成：

- ValueKind / AcquisitionSource / VerificationStatus / QualityGrade；
- Provenance；
- Mode 隔离。

## M2：系统能判断数字能不能算
完成：

- Quantity；
- Unit；
- Conversion；
- Econ Block。

## M3：系统能还原真实生产批次
完成：

- Batch；
- 离线过程历史文件与导入回执；
- 离线化验文件；
- Alignment。

## M4：系统能判断模型能不能用
完成：

- Qualification；
- OOD；
- Model Gate。

## M5：系统能证明建议是否有效
完成：

- Prediction vs Actual；
- Recommendation Effectiveness。

## M6：完成第一条真实生产闭环
完成针状焦试点。

---

# 二十一、Definition of Done

任何生产级功能在标记完成前必须满足：

1. 单元测试完成；
2. 集成测试完成；
3. 生产模式异常路径测试完成；
4. 数据来源可追溯；
5. 权限检查完成；
6. 审计日志完成；
7. 降级和阻断逻辑完成；
8. 文档完成；
9. 不使用 Demo 数据进行正式验收；
10. 工艺或业务负责人签字确认业务规则；
11. 不存在工业系统网络连接、实时订阅、回写或控制代码；
12. 每个外部事实都能追溯到本地源文件 SHA-256、文件内记录和导入回执。

对于依赖真实生产数据或企业执行的任务，必须分别记录两种状态：

- **工程完成**：代码、迁移、自动化测试和断网流程通过；
- **证据完成**：真实批次、业务签字、工况覆盖和实际结果达到验收门槛。

当前没有历史生产数据，K 的正式资格结论以及 P/M 的试点价值结论只能保持“证据待完成”，不得因工程完成自动标记完成。

---

# 二十二、阶段追踪矩阵

| 波次 | 工作流 | 主要数据库变化 | 主要验收组 | 阶段输出 |
|---|---|---|---|---|
| Wave 0 | Q、A | 通用训练证据解耦、退役专属表、运行模式 | TC-RUNTIME、TC-SAFE | 单机离线边界与模块退役闭环 |
| Wave 1 | B、C、D、E、H | `field_dictionary` 扩展、血缘、质量 | TC-DATA、TC-UNIT、TC-DQ | 单个离线事实可识别、可追溯、可阻断 |
| Wave 2 | G、F、I | 导入回执关联、最小批次主线、协调记录 | TC-BATCH、TC-ALIGN、TC-RECON | 单批次原料—过程—产品证据链 |
| Wave 3 | J | 经济运行、明细和批次结果 | TC-ECON | Actual/Estimated/Scenario 可复算 |
| Wave 4 | K、L、O、N | 资格、验证、证据快照 | TC-MODEL、TC-OOD、TC-EVIDENCE | 模型会拒绝、建议有证据 |
| Wave 5 | M、P | 预测观察、建议效果 | TC-PILOT | 系统外执行结果可回录和复盘 |

每个工作流开工前必须把任务项、实际 migration 版本、测试用例编号和源码改动记录到同一阶段验收记录中；未建立追踪关系不得关闭该工作流。
