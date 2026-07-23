# DF1 · 数据工厂架构设计（Fable 设计产物）

> 作者：Fable 5（2026-07-22）｜ 状态：**架构已定稿，待 ⚠ 级模型实现**（DF2/DF3 在本架构的扩展点上生长）
> 对应任务：[list.md](list.md) Wave 1 · DF1（与 Wave 0 并行开跑）｜ 全局裁定 1（dev 永不进真实数据）的工程承接物
> 铁律：**禁写死针状焦拓扑**——针状焦只是第一个「场景配置文件」，不是代码。

## 1. 定位与形态

- **仓内工具，不进产品包**：代码在 `tools/data-factory/`（TypeScript 严格模式，随主工程 tsc；不打进 Electron 安装包，不新增运行时依赖）。入口 `npm run df:gen -- --scenario <file> --out <dir>`。
- **黑盒喂入原则**：工厂只产**标准离线文件**（DCS 样式 CSV、交接模板包 10 张 xlsx、化验长表、价格表），一律从系统正门（导入流水线）喂入，**绝不直写数据库**——这样每次验收同时测了导入链本身。
- **确定性**：`同一场景配置 + 同一 seed + 同一工厂版本 ⇒ 逐字节相同的输出`。禁 `Date.now()`/`Math.random()`；时间全部由配置内 epoch 推导，随机数用带种子 PRNG（mulberry32 即可，种子进 manifest）。这是 DF3 哈希固定与回归基线的前提。

## 2. 流水线总览（七级，DF2/DF3 各占一个既定扩展点）

```
场景配置(scenario.json) ─┐
图谱组态(.cgpack / 组态导出 JSON) ─┴→ ①TopologyModel（解析图谱：节点/边/介质/字段绑定）
                                      ②CycleScheduler（工厂日历：生产日边界/班次/周期结构/检修窗）
                                      ③BatchComposer（原料采购批→掺混→进料批→生产周期→产品批，血缘真值在此出生）
                                      ④MechanismEngine（逐周期解稳态工况 → 沿边传播 → 物料/能量闭合 → 时序展开）
                                      ⑤DefectInjector（DF2 扩展点：病理注入，本期只留接口与 pass-through 实现）
                                      ⑥Emitters（DCS CSV / 化验 xlsx / 模板包 xlsx / 价格表）
                                      ⑦Manifest + TruthLedger（逐文件 SHA-256 + 已知真值清单）
```

各级之间用**纯数据接口**（plain object，可 JSON 序列化）传递，任何一级可单测。

## 3. 输入契约

### 3.1 图谱组态（唯一拓扑来源）

- 读 `.cgpack`（industry-pack-service 既有序列化格式）或图谱导出 JSON；解析出 `nodes / edges(medium, 设计参数) / node_metrics(field_code 绑定)`，字段元数据（单位/precision_abs/量程）以 `field_dictionary` 随包数据为准。
- **工厂对拓扑零假设**：不识别「焦炭塔」这类语义，只识别结构角色——源节点（进料）、汇节点（产品/排放）、转化节点（有机理式绑定）、缓冲节点（罐区，产生批次混合）。角色由场景配置声明或按边方向推断。

### 3.2 机理绑定（数据自洽性的来源）

- 场景配置为每个转化节点声明一组**机理关联式**：`目标字段 = f(上游字段…, 工况参数…)`，表达式**必须经 `expression-rule-service` 的 AST 白名单解析器**（全局裁定 3：pow/exp/ln/sqrt/abs/min/max + `^`，工厂不新建求值路径——从 src 直接 import，这也是它必须是仓内 TS 工程的原因）。
- 机理式分三层：**守恒层**（物料/能量平衡，工厂强制闭合，不可配置关闭）→ **关联层**（收率/质量随工况的映射，场景作者写）→ **噪声层**（测量噪声 ~ precision_abs、过程波动 ~ 配置方差）。先解守恒与关联得到「真值」，再叠噪声得到「测量值」；两者都进 TruthLedger。

### 3.3 场景配置 scenario.json（针状焦=第一份实例，放 `tools/data-factory/scenarios/needle-coke.json`）

```
{ dataset_id, seed, epoch, span_days,
  pack: <.cgpack 路径>, roles: {节点→角色}, mechanisms: {节点→[关联式]},
  regimes: [ {name, weight, setpoint 分布} … ],      ← 多工况（Wave 4 Mondrian 分组的测试原料）
  calendar: {production_day_start, shifts, cycles: {结构/时长分布}, maintenance_windows},
  materials: {suppliers, 牌号, 化验项分布, 到货节奏, 掺混策略},
  lab: {采样时滞分布, 化验项→方法号/精度},
  economics: {价格序列生成参数},                        ← 规则 #15 最小科目口径
  defects: []                                          ← DF2 填充；DF1 期为空数组即合法
}
```

## 4. 输出契约

```
out/<dataset_id>/
  manifest.json          ← dataset_id、seed、工厂版本、场景 SHA-256、逐文件 SHA-256（DF3 注册用）
  truth/ledger.json      ← 逐批次已知真值：真实收率/质量/物料平衡闭合值/工况段边界/血缘对应树/
                            批次经济边际真值/【DF2 起】注入病理清单(类型/位置/参数)
  dcs/<tag>批量 CSV       ← 分钟级，列名=位号，格式对齐 01_位号台账模板的 tag 命名
  lab/03_原料化验记录.xlsx / 07_产品化验记录.xlsx（长表，含采样/检测时间、审核状态、方法号）
  handover/01…10_*.xlsx  ← 交接模板包 10 张全套（复用模板包表头规范；G7 表头签名识别的测试原料）
  price/10_价格表.xlsx
```

**TruthLedger 是数据工厂的灵魂**：验收断言不再是「导入不报错」，而是「系统算出的收率/平衡残差/批次血缘 与 ledger 真值在允差内一致」。每条 TC-BAL/TC-BATCH/TC-DQ 用例都应引用 ledger 字段名断言。

## 5. 各级实现要点（给 ⚠ 实现者）

| 模块 | 要点 |
|---|---|
| TopologyModel | 只读解析；校验 field_code 绑定存在于随包字典；输出拓扑排序后的节点序（机理传播序） |
| CycleScheduler | 由日历配置生成周期实例流（cycle_id、起止时刻、班次标注、检修剔除窗）；跨午夜/生产日边界是一等公民（G2t 的测试原料） |
| BatchComposer | 生成采购批→罐区掺混（缓冲节点按配比混合化验真值）→进料批→按周期切产品批；血缘树全程记录进 ledger |
| MechanismEngine | 每周期：抽工况(regime)→设定点采样→按拓扑序逐节点求值关联式→守恒闭合（残差摊回未测流股）→按分钟展开时序（一阶惯性+过程噪声）→测量噪声按 precision_abs 叠加 |
| DefectInjector | 接口 `inject(series, batches, defectCfg, rng) → {series', batches', injectedTruth[]}`；DF1 交付 pass-through + 接口测试；DF2 逐病理实现 |
| Emitters | 纯格式化，零业务逻辑；xlsx 用仓内既有 exceljs/手写 XML 能力（不引新依赖；若仓内无 xlsx 写库，模板类文件降级为 CSV+UTF-8 BOM，G7 联调时再对齐——实现者开工时核实 `package.json` 后定夺并记录） |
| Manifest | 文件写完后统一算 SHA-256；输出前排序 key，保证字节稳定 |

## 6. 验收（DF1 自身的 DoD）

1. `needle-coke.json` 场景一键生成全套输出；同 seed 重跑两次 manifest 逐字节一致。
2. 换一个**极简三节点场景**（源→转化→汇，5 个字段）也能全套生成——证明未写死拓扑。
3. 生成的物料平衡在 ledger 内闭合（守恒层残差 < 1e-9，噪声前）；叠噪声后残差量级 ≈ 配置的 precision_abs 合成值。
4. 时序 CSV 从数据导入中心（现七 Tab，Wave 2 后为流水线）实际导入成功，映射覆盖率 100%。
5. 表达式全部经 AST 白名单解析器求值（grep 断言：tools/data-factory 内无 `eval`/`new Function`/自写 parser）。
6. 测试段 `SDF1` 落地 run-tests.js（尾部串行纪律），登记待测试追踪表可延迟项。

## 7. 明确不做（防镀金）

- 不做动态仿真/微分方程求解（稳态+一阶惯性展开足够喂出真实病理形态，完整数字孪生是永久禁区）；
- 不做 GUI（纯 CLI；就绪度看板等 UI 一律消费导入后的系统内数据）；
- 不做「真实感调参竞赛」——病理覆盖度（DF2 清单逐项）与真值可断言性优先于视觉逼真。
