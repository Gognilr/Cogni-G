# 操作手册 · 工艺组态中心（page-process-graph）

> 本册逐工具栏按钮、逐字典页签、逐节点属性逐项说明工艺组态中心。
> 主手册见 `操作手册.md`。标记约定：🔒 需二次验证；⚠️ 前置条件/易错点。

---

## 0. 这个页面是干什么的

工艺组态中心是工智策的**工艺知识底座**。它用 AntV X6 画布把装置画成一张**工艺拓扑图谱**（CogniGraph）：
- **节点**：反应器、塔、换热器、泵、阀、传感器、进料口、产品口、采样点、操作单元…
- **有向边**：物料流 / 能量流 / 信号流，表达流向与拓扑。
- **测点绑定**：给关键节点绑定数据字段（field_code），分析时从这些字段取数。

**为什么它是一切的前提**：任务分析的"六层数据包"由图谱子图驱动生成；GraphRAG 子图提取、物理验证（质量守恒/液压头）、图拓扑感知脱敏全部依赖它。
⚠️ **没有图谱节点时，发起 AI 分析会被硬阻断**——首次使用必须先建图谱。

**两种模式**：默认**只读模式**（看图、验证、查字典）；点「✏ 编辑图谱」🔒进入**编辑模式**（拖拽创作、绑点、保存）。编辑是高危操作，需 Capability Token 二次验证。

---

## 1. 界面布局

```
┌──────────────────────────────────────────────┐
│ 顶部工具栏（只读/编辑两套按钮）                  │
├───────────┬──────────────────────┬─────────────┤
│ 🧩组件坞   │   AntV X6 画布        │ 节点属性面板 │
│（编辑时）  │  （节点+边，可缩放）   │（点节点出现）│
├───────────┴──────────────────────┴─────────────┤
│ 字典管理抽屉（点「字典管理」从右侧滑出，7 页签）  │
└──────────────────────────────────────────────┘
```

---

## 2. 顶部工具栏 · 只读模式按钮

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **⊞ 适应窗口** | 缩放至全图可见 | pgFitView | 视图操作 |
| **＋ / －** | 放大 / 缩小 | pgZoomIn / pgZoomOut | 视图操作 |
| **↺ 刷新** | 重载图谱 | pgReload，从数据库重新拉节点/边 | 多人协作后同步 |
| **物理验证** | 检验质量守恒 + 液压头单调性 | pgRunPhysicsValidation（**不写审计日志**） | 通过后分析时图谱序列化为 YAML 注入 Prompt（{{process_graph}}）；不通过提示逆流/失衡 |
| **退役管理** | 查看/执行旧六层表归档 | pgCheckRetirement → 满足条件可执行历史归档 🔒（需 Flagship 许可证） | 旧六层 JSON 表停写，归档到 archive.db |
| **导入 DXF** | 从 P&ID 图纸提取候选节点 | pgImportDxf → 解析 → 人工校对确认(pgDxfConfirmImport)/取消(pgDxfCancelImport) | DXF 解析服务，候选节点人工确认后入库 |
| **字典管理** | 打开字典抽屉 | pgToggleDictDrawer | 见 §5 |
| **事件记录** | 装置级工况事件 | pgOpenDeviceEventPanel | 与任务无关的设备事件（切鼓/换料/掉电…） |
| **✏ 编辑图谱** 🔒 | 进入编辑模式 | pgEnterEditMode（二次验证） | 解锁全部写操作 |

---

## 3. 顶部工具栏 · 编辑模式按钮

进入编辑模式后工具栏切换为：

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **↩ 撤销** | 撤销上一步 (Ctrl+Z) | pgUndo | 编辑历史栈 |
| **🧩 组件坞** | 显示/隐藏左侧组件坞 | pgToggleStencil | 拖拽节点来源 |
| **＋ 节点** | 对话框加节点 | pgAddNodeDialog → 填类型/名称/区域 → _pgDoAddNodeFromDialog | 不想拖拽时用 |
| **⚙ 编号规则** | 配位号自动生成 | pgOpenCodeRuleEditor → _pgSaveCodeRule / _pgResetCodeRule | 位号按 `{prefix}{segment}{seq}` 规则自动编号 |
| **字典管理** | 打开字典抽屉 | pgToggleDictDrawer | 见 §5 |
| **事件记录** | 装置事件 | pgOpenDeviceEventPanel | 同上 |
| **💾 保存变更** 🔒 | 落库 | pgSaveChanges（二次验证） | 写 cp_graph_nodes / cp_graph_edges |
| **✕ 退出编辑** | 回只读 | pgExitEditMode | 未保存会提示 |

> **拖拽创作**：从组件坞拖节点到画布 → 节点间拉线建边 → 弹端口/流量字段对话框 → 保存。
> **连线**会弹对话框选源/目标端口、流向类型（物料/能量/信号）、可绑 DVR 衡算流量字段(linked_flow_field_code)。

---

## 4. 节点属性面板（点击任意节点弹出右侧）

点画布上某节点 → 右侧滑出属性面板，分区如下：

### 4.1 基础信息区
- 显示节点名称、类型、区域、工段、设备类目、坐标 X/Y（只读）、高程 Z、介质、设计压力/温度。
- 编辑模式下底部有 **💾 保存基础信息**(pgInspectorSaveBasic)。

### 4.2 测点绑定区（核心）
标题随节点类型变化：进料口=原料质量指标 / 产品口=产品质量指标 / 采样点=中间产出指标 / 其它=工艺测点。

| 按钮 | 功能 | 使用方法 | 关联业务 |
|------|------|----------|----------|
| **+ 新增指标** | 给节点绑字段 | pgInspectorOpenMetricPicker → 选已有字段(pgInspectorBindField) 或 **快速新建并绑定**(pgInspectorQuickCreateField → pgInspectorQuickCreateSubmit) → pgSaveFieldBinding | 写 `cp_graph_node_metrics`；**field_code 全局唯一，冲突阻断式报错** |
| **解绑** | 移除绑定 | pgInspectorUnbindMetric / pgPickerUnbindField | |
| **标定** | 设测点标定日期 | pgMetricSetCalibration | 数据质量追溯 |

⚠️ 测点绑定是分析能否取到数的关键——**关键节点务必绑齐字段**。

### 4.3 关联边区
- 列出该节点的入边/出边（←输入 / →输出）、边类型，便于核对拓扑。

### 4.4 操作周期区（仅周期型设备，如焦炭塔/反应器）
- **+ 开始新周期**(pgOpenStartCycleModal → pgDoStartCycle)：记录一个操作周期起点（生焦/除焦/coking/decoking 等周期类型）。
- 周期卡可结束(pgEndCycle)、删除(pgDeleteCycle)。
- 关联业务：任务可关联操作周期，周期轨迹特征(__cyc_*)注入分析与训练。

---

## 5. 字典管理抽屉 · 7 个页签

点工具栏「字典管理」从右侧滑出。统一在此维护图谱用到的所有元数据。

### 5.1 区域
- 列表 + **＋ 添加区域**(pgDictAddArea)：区域名 + 百位段（区域编号百位，参与位号自动编码）。删除(pgDictDeleteArea)。

### 5.2 工段
- 列表 + **＋ 添加工段**(pgDictAddStage)：工段名 + 归属区域。删除(pgDictDeleteStage)。
- （另有「⚙ 区域/工段管理」合并视图 _pgAreaStageTab → _pgAddAreaDef / _pgAddStageDef / _pgDeleteAreaDef / _pgDeleteStageDef。）

### 5.3 原料
- 原料目录 + **＋ 新增原料**(pgDictAddRaw)、删除(pgDictDeleteRaw)。
- **展开检验指标**(pgDictToggleRawMetrics) → 加检验字段(pgDictAddRawMetric)/删(pgDictDeleteRawMetric)。

### 5.4 产品
- 产品目录 + **＋ 新增产品**(pgDictAddProduct)、删除(pgDictDeleteProduct)。
- **展开质量指标**(pgDictToggleProductMetrics) → 加(pgDictAddProductMetric)/删(pgDictDeleteProductMetric)。

### 5.5 字段（字段字典，CogniGraph 核心）
按分类筛选 + **＋ 新建字段**(pgDictAddField)、删除(pgDictDeleteField)。每个字段可配置：

| 入口 | 功能 | 关联业务 |
|------|------|----------|
| **经济系数**(pgDictEditEconomics → _pgEconSave/_pgEconDelete) | 配每单位变化的经济影响（CNY） | **C 级商业机密，永不出境**，仅本地决策中心可见 |
| **滞时**(pgDictEditLag) | 设该字段时滞 lag_minutes（可⏱估算） | 多速率时滞配对 |
| **单调约束**(pgDictEditMonotonic → pgMonoAddRow/pgMonoRemoveRow/pgMonoSave) | 设字段对目标的单调方向(±1) | ML 训练单调约束 + 增益矩阵冲突检测 |
| **稳态键**(pgDictToggleSteadyKey) | 标记为稳态识别关键变量 | 数据网关稳态工况识别 |

### 5.6 设备类目
- 设备类目字典 + **＋ 新增**(pgDictAddEquipClass)、编辑(pgDictEditEquipClass)、删除(pgDictDeleteEquipClass)。
- 节点可选设备类目，驱动类属性动态表单。

### 5.7 物性关联式（G6）
- 物性计算式（如水蒸气压 Antoine 方程）+ **新增**(_pgPropCorrAdd)、编辑(_pgPropCorrEdit)、删除(_pgPropCorrDelete)。
- 关联业务：派生字段按关联式 compute_expr 计算。

---

## 6. 其它操作

| 操作 | 入口 | 说明 |
|------|------|------|
| **返回编辑器** | pgReturnToEditor | 从任务数据编辑器跳来时返回 |
| **重置物理基线** | pgOpenResetBaselineModal → pgDoResetBaseline | 配合 ML 灰箱基线 |
| **关闭属性面板** | pgCloseDetail | |
| **跳转图谱节点** | editorJumpToGraphNode（编辑器侧） | 任务字段↔图谱节点互跳 |

---

## 7. 4 条不可逾越的设计纪律（务必知晓）

1. **UI 一致性**：全用 CSS 变量，不写死颜色字号。
2. **field metadata 解耦**：元数据优先查 field_dictionary，回退各层表。
3. **field_code 全局唯一**：节点测点绑定的 field_code 在全系统唯一，冲突**阻断式报错**（不是警告）。⚠️ 绑定/快速新建字段时若提示编码冲突，必须换编码。
4. **安全门**：编辑图谱、保存变更、图谱退役等高危写操作必须经 Capability Token 二次确认。

---

## 8. 常见操作流程

**A. 首次建图谱（必做）**
1. 进入工艺组态中心 → **✏ 编辑图谱**🔒。
2. **🧩 组件坞** 拖入节点，或 **＋ 节点** 对话框添加。
3. 节点间拉线建边，选流向类型 + 端口（可绑流量字段）。
4. 点节点 → 属性面板 → **+ 新增指标** 绑定数据字段（关键测点绑齐）。
5. **💾 保存变更**🔒 → **✕ 退出编辑**。
6. 只读模式点 **物理验证** 确认质量守恒/液压头通过。

**B. 从图纸快速建图**
1. **导入 DXF** → 解析出候选节点 → 人工校对 → 确认入库 → 再补绑测点。

**C. 维护字典**
1. **字典管理** → 区域/工段先建 → 字段字典建字段并配经济系数/单调/滞时 → 节点绑这些字段。

**D. 切换到图谱模式（退役旧表）**
1. 只读模式 **退役管理** → 满足条件（Flagship 许可证）→ 执行历史归档🔒 → 系统切换至图谱模式。
