# V6.5 遗留四项 · 移交提示词（R39 / R40 / R42 / R43）

> 生成日期：2026-08-19　　来源：V6.5 收口轮结束时仍为 ⬜ 的全部登记项
> 用途：整段复制给 ChatGPT / Codex 执行。文中每条事实都已在本仓库源码与活动库上复核过。
> 唯一任务状态源仍是 [list.md](list.md)，本文件不替代它。

---

## 一、给执行者的角色与前置

你要在 `E:\GitHub\Cogni-G`（Electron 43 + better-sqlite3 的工业决策软件「工智策」）上完成四项遗留整改。开工前必须依次读完：

1. [AI 共同工程契约](../AI_ENGINEERING_CONTRACT.md)
2. [当前动态基线](../CURRENT_BASELINE.md)（迁移 head 现为 `v93`）
3. [V6.5 唯一任务状态源](list.md) 里 R39/R40/R42/R43 的登记原文

本项目**处于开发阶段，库里全是种子数据，没有任何生产数据**。因此：破坏性变更不需要存量兼容分支、不需要回填过渡、不需要双写双验。看到自己准备写「为了兼容历史数据」当理由时，先回来重读这一句。

---

## 二、不可协商的纪律

这些是本项目多轮踩坑后固化的红线，违反其中任何一条都会让交付被打回：

1. **先证红、后证绿。** 每加一道断言，必须先把修复回退掉、跑一遍看它变红，再恢复。判据是一句话：**「把修复退掉，这条还绿吗？」** 绿的就是恒真断言，等于没写。本项目已经在这上面栽过三次。
2. **不许为了过门去调数字、放宽产品判据、或把断言改成宽松形式。** 门要守能力，不守实现。
3. **退出码只认落盘。** 一律 `cmd > x.log 2>&1; echo $? > x.exit`，然后回读 `x.exit`。不要用管道判断成败，不要相信任何「看起来跑完了」。本项目里后台通知谎报退出码是常态（一天内错报六次）。
4. **不碰 Git。** 不 commit、不 push、不建分支、不开 PR。用户自己提交。
5. **不要试图删文件**（`rm` / `Remove-Item` 会被策略拦）。需要退役的文件，改为「加废弃声明 + 输出一份 `git rm` 清单」交回。
6. **没把握就写下来，不要编造。** 复现不出来的因果，如实说复现不出来。本轮有个执行者正是因为如实说了「这个因果我复现不出来」，才顺着现象找到了真正的结构性根因。
7. **`npm run verify` 期间不要改仓库里任何文件**，否则会得到退出码 74（不是失败，是「跑的过程中文件变了」）。文档也算。
8. 全程中文。

---

## 三、R39 · 孤儿在线基线门

### 已复核的事实

| 事实 | 证据位置 |
|---|---|
| 门脚本存在且可运行 | `package.json:352` → `"test:v62-g1-characterization-online": "node test/v62-g1-characterization-online.js"` |
| **它不在任何链上** | `package.json` 的 `verify:body` 里只有离线段 `test:v62-g1-characterization`（跑 `v62-g1-characterization-offline.js`），在线段从未被引用 |
| golden 冻结于 2026-08-01 | `test/fixtures/v62-g1/online-baseline.golden.json`，`fixture_version = "v62.g1.online.v1"` |
| golden 用**逐字段精确**比对键集合 | `contract.predict_in_domain.response_keys` 是一份 16 键的排序全集：`aleatoric_uncertainty, anomaly_flags_json, confidence_score, epistemic_uncertainty, feature_alignment, hierarchical_comparator, hierarchical_disagreement, input_coverage, model_version, ood_score, ood_status, prediction_json, recommendation_status_hint, shap_json, trust_score, trust_score_breakdown` |
| 现网 `predict.py` 已多返回三个键 | `ml/engines/predict.py:199-201` 与 `:224-226` 返回 `uncertainty_decision` / `abstain_reasons` / `supplement_evidence`；golden 的 `response_keys` 里一个都没有 → 精确比对必红 |

**⚠ 登记原文的一处更正**：R39 登记写的是四个键「golden 里一个都没有」，其中 `applicability_domain` **不成立**。golden 里确实出现过这个字符串，但它是派生统计字段 `applicability_domain_keys: []`，不是响应键。真正缺失的是三个：`uncertainty_decision`、`abstain_reasons`、`supplement_evidence`。请按三个键处理。

**⚠ 这道门没有被复跑过。** 上面「必红」是从「精确比对 + 键集合已扩张」推出的结构性结论，**不是实测**。**你的第一步就是实跑一次并落盘退出码**，把推断变成事实。跑法（需要 `ml/.venv`；脚本自己起隔离端口和临时 `ML_MODEL_DIR`，不碰既有 17765 服务）：

```bash
node test/v62-g1-characterization-online.js > r39-before.log 2>&1; echo $? > r39-before.exit
```

### 裁定与解决方案

**裁定：重刷 golden 并把门接进链，不退役。**

理由不是「能救则救」，而是这道门有不可替代的职责：V6.2 §四-8 要求「复杂模型必须胜过基线」，该要求的执行依据就是本文件产出的 XGBoost / Conformal / OOD / SHAP / 反算基线数字。退役它等于把那条要求悬空。它烂掉的真正原因不是内容过时，而是**它从来没被接进任何链**——没有链就没有人替它挡回归，冻结三周必然腐坏。**只重刷不接线，三周后会一模一样地再烂一次。**

执行步骤：

1. **先跑红态并落盘**（上面那条命令），把实际 diff 存档。逐条确认差异**只**来自新增的三个响应键；若还有别的差异（尤其是 `metrics` 段的浮点，相对容差 `METRIC_RTOL = 0.05`），**停下来单独登记**，不要一并刷进 golden——那是语义漂移，不是键集合扩张。
2. 重刷：`V62_G1_UPDATE_GOLDEN=1 node test/v62-g1-characterization-online.js`。
3. 把 `fixture_version` 从 `v62.g1.online.v1` 升到 `v62.g1.online.v2`，并在 golden 的 `scope` 字段里写清这次重刷的原因和日期。
4. **连跑两轮确认稳定**（隔离服务有端口与子进程回收逻辑，一轮不足以证明可复现）。
5. **接线**：挂到 `test:v65-heavy`（**不是** `test:v65-light`、**更不是** `verify:body`）。原因是它需要真的 ML 侧车进程；本轮已经有人把一道需侧车的门错挂进常规链，直接导致完整 `verify` 退出码 1。

### ⚠ 这道门里有一批**故意冻结的错误行为**，不要顺手修

V6.2 G1 的定位是「现状表征」——它冻结的是**当时的真实行为，包括已知缺陷**，供后续 H2/H5/O2/O3 拿同样本做对照。最扎眼的一条：golden 里 `predict_in_domain`（域内样本）的 `ood_status` 是 `"out_of_dist"`，也就是 OOD 判别器区分不了域内域外。**这是被有意冻结的现存缺陷，不是本任务的 bug。** 重刷 golden 时如果发现它变了，说明有人在别处动了 OOD 逻辑，这是需要单独登记的重要信号，而不是「终于修好了」。同理，不要在本任务里「顺手改进」任何模型行为。

---

## 四、R40 · 演示种子把强度量当数量计价

### 已复核的事实

`src/main/db-seeds-demo.ts:596` 的 `seedDemoFieldLinks()` 往 `econ_field_links` 写六行绑定，**六行全错**：

| field_code | item_code | link_role | 该字段实际是什么 |
|---|---|---|---|
| `rm_fcc_slurry_density_20` | `demo_fcc_slurry` | consume | 密度 g/cm³ |
| `rm_fuel_gas_heat_value` | `demo_fuel_gas` | consume | 热值 MJ/Nm³ |
| `h101_outlet_temp` | `demo_grid_electricity` | consume | 温度 ℃ |
| `t101_settling_temp` | `demo_steam` | consume | 温度 ℃ |
| `prod_needle_coke_true_density` | `demo_needle_coke` | output | 真密度 g/cm³ |
| `prod_light_hc_density_20` | `demo_light_hc` | output | 密度 g/cm³ |

`econ_field_links` 的语义是「这个字段的数值就是该经济条目的**消耗量 / 产出量**」，会被直接乘单价。而判据函数 `econMetricType()`（`src/services/economic-calc-service.ts:237`）按单位与字段名分类，上述六个分别落到 温度指标 / 物性指标 / 热值指标，**没有一个是「数量字段」**。于是 `economic-calc-service.ts` 走 `NON_QUANTITY_FIELD` 分支，产出阻断行「"X"是物性指标，不是可以直接乘单价的数量」。

**产品的行为是对的，错的是种子数据。** 目标机测试说明里已把这几条阻断行标注为「不是故障」。

### ⚠ 最容易做错的一步

同一文件紧邻的 `seedDemoFieldEconomics()`（`db-seeds-demo.ts:621`）给**同样这几个字段**写了边际系数（如「油浆密度每升高 1 单位 → −26000 元」）。**那张表和那个机制是完全正确的**：强度量本来就该用「边际系数」表达经济含义，而不是「乘单价」。

**绝对不要把 `seedDemoFieldEconomics` 一并删掉或改掉。** 本项目有过血的教训：被点名修 A 列，结果把同一行的 B 列一起改坏。本任务只动 `econ_field_links`，不动 `field_economics`。

### 解决方案

先明确否掉一个看似省事的岔路：`econ_field_links` 有 `pricing_eligibility='approved_conversion'` + `formula_id` 这条「经审核换算」通道。**它救不了这六条**——密度、温度在物理上根本无法单独折算成数量（密度要乘体积才是质量，而演示种子里没有体积字段）。走这条路只能靠编一个假公式凑数，等于用伪造配置糊住问题。不要走。

**推荐方案：补齐真正的演示数量字段，把 `econ_field_links` 改绑到它们上。** 按顺序：

1. 在 `field_dictionary` 里补六个演示**数量**字段，单位必须让 `econMetricType()` 判为「数量字段」（即单位不含 `c` / `f` / `g/cm3` / `kg/m3` / `mj/` / `%` / `ppm`，字段名也不含 `temp` / `density` / `heat_value` / `quality` / `yield` / `ash` / `sulfur`）。建议：
   - `rm_fcc_slurry_feed_qty`（油浆进料量，t）
   - `rm_fuel_gas_consumption_qty`（燃料气耗量，Nm³）
   - `util_grid_electricity_qty`（外购电量，kWh）
   - `util_steam_consumption_qty`（蒸汽耗量，t）
   - `prod_needle_coke_output_qty`（针状焦产量，t）
   - `prod_light_hc_output_qty`（轻烃产量，t）

   **命名必须先对着字段字典的既有规范核一遍**（本项目历史上因为凭印象用旧大写码，导致整条 ML 链失效过一次；真实规范是小写蛇形 `field_code`）。

2. 给演示黄金任务在三张值表的**正确列**里补上数值。列名不要凭记忆写，照抄 `economic-calc-service.ts:326-332` 那段 UNION：
   - `task_process_metric_values.actual_value`
   - `task_raw_material_metric_values.value_number`
   - `task_product_result_values.actual_value_number`

   数值要**和现有演示单价、以及各条目的 `default_unit` 对得上**，让算出来的成本 / 收入是量级合理的数（不要写 1 或 999 这种一眼假的占位值）。

3. 把 `seedDemoFieldLinks()` 的六行改绑到新字段，`link_role` 保持 consume / output 不变，并补 `pricing_eligibility='direct'`。

4. **同步改演示数据清理**：`src/services/demo-data-service.ts` 的清理链按 `pack_id='builtin-needle-coke-demo'` 与 `item_code LIKE 'demo_%'` 删演示行（见 `demo-data-service.ts:132-135`、`:381-382`）。新增的字段字典行和任务值行**必须被同一套标记覆盖**，否则「一键清除演示数据」会留下孤儿。本轮刚因为这个模式吃过一次亏：四张任务层级表没进清理清单，直到语料变全了才暴露。

5. 验证（用一份活动库的**副本**，不要在活动库上试）：跑一次演示任务的经济核算，确认 `blocked_lines` 里不再有这六个字段的 `NON_QUANTITY_FIELD`，且 `raw_cost` / `product_revenue` 是合理数值。

6. 改完后回头**订正** [功能测试安装包-目标机测试说明](功能测试安装包-目标机测试说明.md) 第六节第 5 条——那条现在写的是「会看到几条无法计价的阻断行，不是故障」，修好后这句话就不成立了。

---

## 五、R42 ·「BLOCKED」一词承载多套语义

### 已复核的事实 —— **实际是三义，不是登记里写的两义**

| # | 语义 | 定义位置 | 行为 |
|---|---|---|---|
| ① | **内容裁决** | `production-evidence-gate-service.ts:45`：`EvidenceStatus = 'QUALIFIED' \| 'CONDITIONAL' \| 'EXPERIMENTAL' \| 'BLOCKED'` | 七维联判的四态之一。快照**照常持久化**，只是内容判为不可采信 |
| ② | **发布结果** | `src/shared/contracts/production-evidence-snapshot-v2.ts:86-87`：`{ status: 'BLOCKED'; persisted: false }` | v2 发布入口拒绝写入，`C1_*` 原因码，**一行都不落库** |
| ③ | **生命周期列的默认值**（本轮新查明，登记里没有） | `src/main/migrations/v074.ts:54`：`snapshot_status TEXT NOT NULL DEFAULT 'BLOCKED' CHECK(... IN ('VALID','STALE','REVOKED','BLOCKED'))` | 该列本意是工件生命周期。而 v2 发布路径只写 VALID / STALE / REVOKED（`production-evidence-gate-service.ts:1491` 硬校验三态），所以列里的 `'BLOCKED'` 实际含义是**「v1 遗留、从未进入 v2 生命周期」** |

活动库实测（`%APPDATA%\工智策\chemical-decision.db`）：

```
snapshot_contract_version=1 → snapshot_status='BLOCKED', evidence_status='BLOCKED', 2190 行
snapshot_contract_version=2 → snapshot_status='VALID',   evidence_status='QUALIFIED',  35 行
```

**这两个 `'BLOCKED'` 同时出现纯属巧合，必须分开理解**：`snapshot_status` 的 BLOCKED 来自**列默认值**（语义③，「没进 v2 生命周期」）；`evidence_status` 的 BLOCKED 来自七维判定（语义①，2190 条 v1 快照全部因 `model_status IS NULL → MODEL_NOT_VALIDATED` 而阻断）。两者恰好都是这个词，于是从数据上完全看不出区别。

本轮两名执行者各在这上面误判过一次，另有一次是在给用户的汇报里错误断言「BLOCKED 快照没记原因」（实际原因一直在 `evidence_json` 里）。**这不是措辞洁癖，是已经产生了三次实际误判的可靠性问题。**

### 解决方案

分两步，第二步必须先分析再动手。

**第一步（安全、可直接做）：给语义②改名 `BLOCKED` → `REJECTED`。**

爆炸半径很小，已核实**只有两个源文件**涉及发布结果这一态：`src/services/production-evidence-gate-service.ts` 与 `src/shared/contracts/production-evidence-snapshot-v2.ts`。注意全仓有 105 个文件出现 `'BLOCKED'` 字符串，**绝大多数是语义①的内容裁决，一个都不能动**。

做法：

- 改的是类型联合里的字面量与构造点，不是全局替换。**严禁 `sed` 全仓替换这个词。**
- 逐个改动点回答一句话：这里的 BLOCKED 是「没写库」还是「写了但内容不合格」？只有前者改。
- 改完跑 `tsc`，类型系统会替你抓漏。
- 在 `production-evidence-snapshot-v2.ts` 的类型定义处写一段注释，把三套语义的区别钉死在代码里，让下一个人读类型就知道。

**第二步（必须先分析，禁止直接改数据）：处理 `snapshot_status` 列里那 2190 个语义③的 `'BLOCKED'`。**

看起来「把 v1 行的 snapshot_status 改成 VALID」很自然，**但先别动**。这 2190 行现在被所有 `WHERE snapshot_status='VALID'` 的查询过滤掉；一旦改成 VALID，它们会突然出现在各种列表、统计、失效传播里。你必须先做完这件事再决定：

1. 全仓搜出所有读 `snapshot_status` 的地方（服务层、IPC、渲染层、门禁脚本，以及 `v074.ts:97 / 106 / 147-151` 那几个**触发器**——触发器里有状态迁移约束 `VALID→STALE/REVOKED`、`STALE/BLOCKED→REVOKED`）。
2. 逐处判断：如果这 2190 行变成 VALID，这里的行为会怎么变。
3. 把结论写下来再决定改法。**若结论是「影响面不可控」，正确处置是给列加一个明确的第五态（如 `LEGACY_V1`）并同步改 CHECK 与触发器，而不是硬塞进 VALID。**

不要因为「开发阶段没有生产数据」就跳过这个分析——那条规则说的是「不必写兼容代码」，不是「不必想清楚后果」。

---

## 六、R43 · 快照查不到首因

### 已复核的事实

`production_evidence_snapshots` 共 39 列，其中六列是维度投影：`data_grade`、`model_status`、`ood_status`、`rule_status`、`safety_status`、`economic_status`。**没有 `blocked_reason_code`**，也**没有 MV 维的投影列**（按 v50 契约 §0-1，MV 维不落列）。

后果：MV 维阻断的快照，六个投影列看起来都不刺眼，纯 SQL 视角下完全无从判断它为什么被拦。实测活动库里最大的一组正是这样：

```
data_grade='A', model_status=NULL, ood_status=NULL, rule_status='unverifiable',
safety_status='NO_LIMIT_DEFINED', economic_status='DECLARED_MISSING'   → 1690 行
```

首因（`MODEL_NOT_VALIDATED` + `TARGET_NOT_MV`）只存在于 `evidence_json` 里。

**⚠ 两种契约版本的 JSON 路径不同，这是本项做错的最大坑：**

| 版本 | 首因所在路径 | 实测样例 |
|---|---|---|
| v1（2190 行） | **顶层** `reasons[]` | `[{"dim":"MODEL","code":"MODEL_NOT_VALIDATED",…},{"dim":"MV","code":"TARGET_NOT_MV",…}]` |
| v2（35 行） | `consumer_refs.evidence_gate.reasons[]` | 同结构，嵌在 `consumer_refs.evidence_gate` 下 |

只按其中一条路径写投影，另一批就会**恒为 NULL**——而且因为当前 v2 那 35 行全是 QUALIFIED（本来就没有 reasons），这个 bug 在现有语料上**不会变红**，会被恒真断言直接放过去。

### 解决方案

**推荐：加只读投影列，不加视图。**

先解决登记里那句「不改哈希内容」的顾虑——这一点**已经由代码保证**，可以放心：`hashCanonicalSnapshotContentV2()`（`production-evidence-gate-service.ts:1413-1421`）显式禁止 `id / created_at / published_at / status / snapshot_status` 出现在被哈希内容里，注释写得很清楚「v2 内容身份明确排除发布行身份、墙钟时间和生命周期；这些字段只能留在表列 / 审计」。**加表列 = 安全；往 `evidence_json` 里塞 = 会改掉全部 2225 行的 `snapshot_sha256`，绝对禁止。**

执行步骤：

1. 新建迁移 `v094.ts`，加两列（都可空）：
   - `blocked_reason_code TEXT` —— 首因码。多因时的取值口径**必须在注释里写死**并在测试里断言；建议取 `evaluate()` 的收集顺序第一个（DATA → MODEL → OOD → RULE → SAFETY → MV，见 `production-evidence-gate-service.ts:110-125`），因为那就是产品自己的优先级。
   - `blocked_dims TEXT` —— 全量维度清单，逗号分隔或 JSON 数组，避免多因场景丢信息。
2. 在同一迁移里回填，**必须 `COALESCE` 覆盖两种 JSON 形状**：

   ```sql
   COALESCE(
     json_extract(evidence_json, '$.reasons[0].code'),
     json_extract(evidence_json, '$.consumer_refs.evidence_gate.reasons[0].code')
   )
   ```

3. 在发布路径（`production-evidence-gate-service.ts` 的 INSERT，约 `:1606`）同步写入这两列，别只做一次性回填——否则新发布的快照又是 NULL。
4. **写反例**：造一条 v2 形状的 BLOCKED 快照，断言它的 `blocked_reason_code` 不是 NULL；再为 v1 形状造一条。只在现有 35 条 QUALIFIED 上测等于没测。**两条都要先证红。**

### ⚠ 三个会让这道题翻车的坑

1. **新列会被退化扫描抓住。** `scripts/v65-degeneracy-scan.js` 会扫全库列，`blocked_reason_code` 对非阻断行天然是 NULL，会被报为退化。正确处置是加一条**带真实检查的**豁免到 `scripts/v65-degeneracy-exemptions.json`（当前 157 条），豁免说明要写清「仅阻断行有值」这个语义。**不要写一条检查跑了却匹配不到任何东西的豁免**——那叫僵尸豁免，本轮刚删掉两条。
2. **新迁移必须在 `LATEST_PACK_ARTIFACTS` 里登记正 / 反向脚本**（参照 `test/domains/f1-v47-migration.js:219` 与 `test/domains/g1-file-adapters.js:328` 对 v47 / v48 的断言写法）。漏登记会被门直接拦。
3. **迁移不得引用可选旧列或尚未建的表**，否则在老库上整包回滚。守卫要覆盖回填语句、索引、**以及迁移自己的断言**——最后这项最容易漏。另外 `ALTER TABLE ... RENAME` 会重解析整个 schema，如果你的实现走了「建新表重建」路线，必须用 `legacy_alter_table` 把 RENAME 包住。

---

## 七、交付要求

1. **四项各自独立可回退。** 不要把 R39 的 golden 重刷和 R43 的迁移混在一起交。
2. **每项都要给出「先红后绿」的实测证据**：红态日志片段 + 退出码文件内容 + 绿态同样两份。没有红态证据的绿，本项目一律不认。
3. **完整门禁只在四项全做完后统一跑一次**：

   ```bash
   npm run verify > verify.log 2>&1; echo $? > verify.exit
   ```

   然后**回读 `verify.exit`**。跑之前确认工作树没有正在编辑的文件（否则得 74）。R43 动了数据库，属于必须跑完整门的类别；R39 只改 fixture 与接线，但因为动了 `package.json`，也要跑。
4. **更新 [list.md](list.md)** 里 R39 / R40 / R42 / R43 的状态与实施记录，写清做了什么、验证到什么程度、以及**没做什么**。R42 第二步如果分析后决定不动数据，把分析结论和理由写进去，那也算完成。
5. **不要自行给这四项排优先级、或以「工作量大」为由砍掉其中一项。** 本项目的口径是没有工期、彻底解决；剔除某项只能给实质理由（命题不成立），不能给工作量理由。做不完就如实说做到哪一步了。
