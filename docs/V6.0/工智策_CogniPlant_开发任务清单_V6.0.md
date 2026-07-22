# 工智策 CogniPlant 生产级落地改造——开发任务清单 V1.0

## 一、使用说明

本文档用于将《工智策 CogniPlant 生产级落地改造方案 V1.0》拆解为可执行研发任务。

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
- 禁止 ASSUMED 数据进入正式分析；
- 禁止测试模型被标记为 Production；
- 禁止未知来源数据参与正式经济核算；
- 禁止降级后继续生成“正式建议”。

### 验收
生产模式数据库中不得出现来源为 demo 的正式生产批次。

---

## A-02【P0】生产模式醒目标识

所有页面顶部显示当前运行模式。

生产模式显示：

`生产环境 / Production`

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
  qualityCode: string;
  dataClass: DataClass;
  originalValue?: unknown;
  transformationHistory: TransformationStep[];
  version: number;
}
```

## B-02【P0】新增 DataClass 枚举

```text
ACTUAL
LAB
MANUAL_VERIFIED
CALCULATED
RECONCILED
PREDICTED
SIMULATED
RECOMMENDED
ASSUMED
```

## B-03【P0】上下文构建器强制带来源

修改 TaskContextBuilder。

任何字段进入分析上下文时必须带：

- 来源；
- 数据类别；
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

每个工艺变量必须维护：

- 业务名称；
- 技术代号；
- 变量类型；
- 变量角色；
- 维度；
- 标准单位；
- 允许单位；
- 来源系统；
- 是否可操纵；
- 是否可进入模型；
- 是否可进入经济计算；
- 工业上下限；
- 设计上下限；
- 默认质量规则。

## D-04【P1】工艺组态中心升级

节点指标编辑器增加上述字段。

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

定义：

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

# 八、工作流 G：数据接入与时间对齐

## G-01【P0】Historian Adapter 接口

统一：

```ts
queryTags()
queryRange()
queryAggregate()
getQuality()
```

第一阶段可以使用：

- CSV Adapter；
- Excel Adapter；
- 企业 Historian API Adapter。

## G-02【P1】LIMS Adapter

实现正式化验导入。

必须保留：

- 样品号；
- 采样时间；
- 检测时间；
- 审核状态；
- 检测方法。

## G-03【P1】MES/ERP Adapter

试点阶段至少支持：

- 原料批次；
- 采购价格；
- 产品产量；
- 产品结算价格。

## G-04【P0】开发 batch-alignment-service.ts

解决：

- DCS 时间窗；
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

新增：

```text
Development
Validated
Shadow
Qualified
Production
Suspended
Retired
```

## K-02【P0】开发 model-qualification-service.ts

负责：

- 数据资格；
- 时间外验证；
- 批次外验证；
- OOD；
- 工程精度；
- Shadow 结果。

## K-03【P0】生产建议模型门

只有：

`Qualified` 或 `Production`

模型允许进入正式建议链。

## K-04【P1】Champion/Challenger

正式模型：

Champion。

候选模型：

Challenger。

支持自动比较，但替换必须人工批准。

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
- 推荐 DOE；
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
- DCS；
- 中间化验；
- 产品化验；
- 能耗；
- 实际经济。

## P-02【P0】历史盲测

要求模型在不知道最终结果的前提下预测。

## P-03【P1】Shadow Mode

连续运行：

- ≥30 个独立批次；
- 或 ≥3 个月。

## P-04【P1】Advisory Mode

生产建议必须人工批准。

## P-05【P2】Controlled Trial

仅允许低风险建议。

必须完成：

- 工艺审批；
- 规则检查；
- 安全评估；
- 必要时 MOC。

---

# 十八、研发优先顺序

## 第一批必须完成

```text
A
B
C
D
E
F
H
J
K
L
N
```

这是 Production-Grade 核心底座。

## 第二批

```text
G
I
M
O
```

完成真实生产闭环。

## 第三批

```text
P
```

进入现场验证。

---

# 十九、建议里程碑

## M1：系统能判断数据真假
完成：

- DataClass；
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
- Historian；
- LIMS；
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

# 二十、Definition of Done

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
10. 工艺或业务负责人签字确认业务规则。

