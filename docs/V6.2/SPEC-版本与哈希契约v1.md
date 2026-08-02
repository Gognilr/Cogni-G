# SPEC · 版本与哈希契约 v1

> 交付任务：V6.2 G3（门 TC62-VERSION）。冻结日期：2026-08-01。
> 状态源：[list.md](list.md)。上游契约：[SPEC-工业语义规范v1.md](SPEC-工业语义规范v1.md)（G2）。
> 消费方：C1（权威快照）、C2（四路编译）、G4（资源 ACL 与审计原子性）、O5（决策收据）、W6（MOC 图谱版本）、V1（迁移与 schema 契约门）。
>
> 本规范回答一个问题：**「这个结论是依据哪一版定义做出的，那一版还成立吗？」**
> 不回答"结论对不对"（属 V3）、"谁有权看"（属 G4）。

---

## 一、立项时的实测事实

以下四条是 2026-08-01 全仓扫描与源码逐处核对的结果，不是推断。它们共同说明：
本仓已有大量哈希，但**没有一份可依赖的版本契约**。

### 1.1 至少四份互不兼容的规范化实现，外加数十处裸 `JSON.stringify`

`createHash('sha256')` 出现在 **53 个文件、88 处**。其中自建"规范化"的有四份：

| 位置 | 做法 | 与其他份的分歧 |
|---|---|---|
| `src/services/workflow-service.ts:44` | 递归键排序 + `JSON.stringify` | — |
| `src/services/run-manifest-service.ts:61` | 与上者逐字重复的副本 | 同一段逻辑两处维护 |
| `src/services/ml-lineage-invalidation-service.ts:90` | 自行拼字符串 | `undefined` 输出字面量 `'null'`，数组处理与前两者不同 |
| `src/shared/ml/window-feature-schema.ts:264` | 递归键排序，**唯一有 Python 镜像** | 只覆盖该 schema，不通用 |

其余处直接对业务对象 `JSON.stringify` 后取哈希。

### 1.2 `decision_run_manifests` 的三个版本锚列恒为 NULL

表在 V5.5 R2 就声明了 `graph_sha256` / `rule_set_sha256` / `unit_set_sha256`，
但三个调用方一个都不传：

- `src/services/scaleup-service.ts:984` —— 显式写 `graphSha256: null`；
- `src/services/whatif-service.ts:115` —— 三者均不传；
- `src/main/ipc/task.ts:466` —— 只传 `ruleSet`，无 graph/unit。

即：**"上游变了 → 历史决策失效"这条能力此前没有输入。**

### 1.3 `graph_snapshots` 是死表

自 v13 建表至今，`src/` 内**无任何写入或读取方**（唯一引用是 `referential-integrity-service.ts:59`
的孤儿检查）。原写入方 MOC 已在 v43 退役删表。
故图谱版本锚**不能取自 `graph_snapshots`**——读它只会得到空集，并伪造出一个稳定的空哈希。

### 1.4 失效传播只覆盖 ML 血缘一条线

`ml-lineage-invalidation-service.ts` 的来源枚举是
`IMPORT_RECEIPT | PRODUCTION_BATCH | STEADY_WINDOW | LABEL | LINEAGE`。
没有任何一条边表达"图谱改了"或"单位换算改了"。

---

## 二、规范化与哈希

唯一实现：`src/shared/contracts/canonical-hash.ts`。**新代码不得再自建规范化函数。**

### 2.1 规范化规则（改任一条都必须升本规范版本）

| # | 规则 | 理由 |
|---|---|---|
| 1 | 对象键按 UTF-16 码元升序，递归 | 消除键顺序依赖（§1.1 的假不等） |
| 2 | 数组保持原顺序 | 顺序是数组的语义，排序会抹掉它 |
| 3 | `-0` 归一为 `0` | 同一数值不得产生两个哈希 |
| 4 | 对象属性值为 `undefined` → **剔除该键** | JSON 数据模型里"没有这个键"与"值为 undefined"本就不可区分 |
| 5 | 数组元素为 `undefined`/稀疏洞 → **抛错** | 数组位置有序，静默补 `null` 会让"缺值"与"值为 null"合并 |
| 6 | `NaN` / `±Infinity` → **抛错** | `JSON.stringify` 把它们与 `null` 折叠成同一字节串 |
| 7 | `bigint`/`symbol`/函数/`Date`/`Map`/`Set`/类实例 → **抛错** | 不替调用方选一种隐式表示 |
| 8 | 循环引用 → **抛错**（先于深度上界判定） | 诊断信息必须指向真正的病因 |

**核心裁定：宁可抛错，不做静默降级。**
规则 6 挡的是最危险的一类失效——`JSON.stringify({v:NaN})`、`{v:Infinity}`、`{v:null}`
产出同一字节串，于是「哈希一致 ⇒ 内容一致」这个反向推断不再成立，
而收据复现校验依赖的正是反向推断。

规则 4 与规则 5 的不对称是刻意的：对象是无序键值集合，数组是有序序列。

### 2.2 哈希形态

- 裸摘要：`contentSha256(value)` → 64 位小写十六进制（与既有 `*_sha256` 列同形态，供共存期使用）；
- 引用形态：`contentHashRef(value)` → `sha256:<64 hex>`。**新写入一律用引用形态**，
  以便日后更换算法时旧值仍可识别。

### 2.3 Python 镜像安全子集

本规范**不**笼统宣称"与 Python 一致"。两语言存在三条**实际**分歧：

1. **指数记法**：JS `1e-7` → `"1e-7"`，Python → `"1e-07"`；
2. **键排序基准**：JS 比较 UTF-16 码元，Python 比较 Unicode 码位——
   星芒面字符（U+10000 以上）的代理对首元排序位置相反；
3. **孤立代理**：JS 转义为 `\udXXX`，Python `ensure_ascii=False` 直接输出。

需要跨语言比对哈希的载荷必须先过 `assertPythonMirrorSafe()`：
数值限定在 `|x| = 0` 或 `1e-6 ≤ |x| < 1e21`，字符串与键限定在 BMP 内。

---

## 三、版本化工件

唯一定义：`src/shared/contracts/artifact-version.ts`。九类：

| 种类 | 中文 | 作用域 | 可重算 | 当前有生产方 | 归属 |
|---|---|---|---|---|---|
| `GRAPH_REVISION` | 图谱定义版本 | 工艺 | 是 | ✅ G3 | G3 / W6 |
| `FIELD_SEMANTIC_SET` | 字段语义集 | 工艺 | 是 | ✅ G2 | G2 / I3 |
| `UNIT_SET` | 单位与量纲集 | 全局 | 是 | ✅ G3 | G3 |
| `CONSTRAINT_SET` | 约束规则集 | 工艺 | 是 | ✅ G3 | G3 / O1 |
| `FEATURE_SCHEMA` | 特征契约 | 全局 | 是 | ✅ V6.1 M9 | M9 |
| `MECHANISM_SCHEMA` | 机理片段规范 | 全局 | 是 | ✅ H1 | H1 |
| `EVIDENCE_SNAPSHOT` | 生产证据快照 | 实例 | **是** | ✅ C1 v2 | C1 |
| `COMPILER_MANIFEST` | 编译与运行清单 | 实例 | 是 | ✅ 存量 R2 | R2 / C2 |
| `DECISION_RECEIPT` | 决策收据 | 实例 | **否** | ❌ 占位 | O5 / W7 |

G3 任务描述点名八类；第九类 `FIELD_SEMANTIC_SET` 是 G2 已交付的事实，
且 PLAN §4.4 的 `CanonicalContextIR.semantics.schema_sha256` 直接引用它。
不纳入 DAG，语义修订就无法向下游传播失效。

**`implemented: false` 的工件在服务层被拒绝注册**（错误码 `AV_KIND_NOT_IMPLEMENTED`）。
当前仅 `DECISION_RECEIPT` 仍未交付；H1 的 `MECHANISM_SCHEMA` 已登记七类声明式片段，
但模板仍是 `SPEC_ONLY`，现场公式与参数必须通过新 revision/批准链后才能作为生产机理。

### 3.1 身份

```
artifact_uid = <kind>@<scope_key>#<sha256 十六进制>
```

三段都必要：种类让身份自解释；作用域让"A 工艺的图谱"与"B 工艺的图谱"
即使内容相同也是两个工件（它们的下游不同）；内容哈希让同内容天然幂等。

**不用自增主键或 UUID**——那样同一份内容重复注册会得到两个身份，
幂等注册与"同输入同哈希"就都失去意义。

该等式由数据库 CHECK 直接钉死，绕过服务层的裸 `INSERT` 同样造不出不自洽的行。

### 3.2 依赖 DAG

```text
GRAPH_REVISION ──┐
FIELD_SEMANTIC_SET ┼──→ EVIDENCE_SNAPSHOT ──┐
UNIT_SET ────────┘                          │
        │                                   ├──→ COMPILER_MANIFEST ──→ DECISION_RECEIPT
        └──→ MECHANISM_SCHEMA ──────────────┤                              ▲
FEATURE_SCHEMA ─────────────────────────────┤                              │
CONSTRAINT_SET ─────────────────────────────┴──────────────────────────────┘
（GRAPH_REVISION / FIELD_SEMANTIC_SET / UNIT_SET 同时直连 COMPILER_MANIFEST）
```

`COMPILER_MANIFEST` 刻意**同时**直连三个根锚，而不是只经由 `EVIDENCE_SNAPSHOT`：

1. 那三个锚是清单**自己**的列，它确实直接钉住了它们；
2. C1 交付前根本没有快照。若只留间接路径，改一次图谱传播不到任何清单，
   失效传播要等 C1 才有意义——**而清单此刻就在生产**。

C1 落地后形成菱形；DAG 允许菱形，传播闭包按 uid 去重。

未在表中声明的依赖边一律拒绝（`AV_UNDECLARED_DEPENDENCY`）——
越级或反向连边会让"传播必然终止"这个性质失去证明。

---

## 四、失效传播

### 4.1 四个状态

| 状态 | 含义 | 可作新决策依据 | 可作历史复现依据 | 向下游传播 |
|---|---|---|---|---|
| `ACTIVE` | 当前有效 | ✅ | ✅ | — |
| `SUPERSEDED` | 被同作用域的新版本顶替 | ❌ | ✅ | **否** |
| `STALE` | 上游变了，引用的事实不再是最新 | ❌ | ✅ | 是 |
| `REVOKED` | 上游被撤销，当时依据的事实本身是错的 | ❌ | ❌ | 是 |

**`SUPERSEDED` 不传播**是关键裁定：一份历史清单引用的是被顶替的那版图谱，
这恰恰是它应该引用的东西，把它标脏是错的。

**`STALE` 与 `REVOKED` 的区别不是程度，是种类**：
前者说"这不是最新的"，后者说"这从来就不对"。因此只有 `REVOKED` 毁掉复现价值。

### 4.2 传播规则（唯一一条）

> 上游 `REVOKED` → 下游 `REVOKED`；上游 `STALE` → 下游 `STALE`。

**不设边级豁免。** 一旦允许"某些边可以吸收撤销"，
"这份收据依据的数据是错的但收据仍然有效"就会变成可配置的说法，
而这正是失效传播要防的那件事。需要保留历史的场景由 `SUPERSEDED`
与工件不可变性满足，不靠削弱撤销实现。

### 4.3 状态跃迁

单调，且**永不回到 `ACTIVE`**：

```
ACTIVE → {SUPERSEDED, STALE, REVOKED}
SUPERSEDED → REVOKED      STALE → REVOKED
REVOKED = 终态
```

"撤销后又生效"只能表达为注册新版本。由两条数据库触发器兜底。

### 4.4 传播是定向的，不按作用域连坐

影响面沿依赖边做传递闭包，只标记真正钉了该上游的工件。
同工艺内互不相干的另一条线不受影响。**预览与执行共用同一段推导**，
杜绝"预览说 1 条、执行改 3 条"。

这与 `ml-lineage-invalidation-service.ts` 的样本级精确失效同一原则
（那里写明：按快照连坐会让一次撤销抹掉整池好数据）。

---

## 五、与既有服务的分工

| 服务 | 管什么 | 粒度 |
|---|---|---|
| `ml-lineage-invalidation-service.ts` | 数据来源 → 训练快照 / 候选 / 运行 / 资格 | 单条样本 |
| `artifact-version-service.ts`（本规范） | 定义与契约 → 快照 → 清单 → 收据 | 一份工件 |

两者在 `EVIDENCE_SNAPSHOT` 处相邻但不重叠：
ML 那边回答"这批样本还能用吗"，这边回答"这份结论依据的定义还是当时那套吗"。
**不互相代理、不互相写表**（遵 PLAN §2.1 不建平行真相表）。

---

## 六、锚的内容边界

| 锚 | 取 | 不取 | 理由 |
|---|---|---|---|
| `GRAPH_REVISION` | 启用节点的类型/位号/设备类/绑定字段、启用边的类型/端口/介质/流量绑定、字段绑定 | **画布坐标 `x`/`y`、时间戳** | 挪动一个节点的画布位置不应让全部历史决策过期 |
| `FIELD_SEMANTIC_SET` | 该工艺全部字段的 `semantic_id` + 语义列 + `semantic_revision` | 别名、显示名 | 别名是现场称呼，不改变语义（G2 已由 TC62-SEM-001/002 钉死） |
| `UNIT_SET` | `unit_conversions` 全表 + `field_type_dimensions` 全表 | — | 换算因子改一位小数，历史衡算就不再可复现 |
| `CONSTRAINT_SET` | **仅启用的**、作用于该工艺或全局的规则 | 已禁用的规则 | 禁用一条规则等于放宽准入，必须换版本；但改动一条从未生效的规则不应让全部历史结论过期 |

`FEATURE_SCHEMA` 身份**沿用** `WINDOW_FEATURE_SCHEMA_V1_HASH`，本规范不另算一份。

---

## 七、稳定错误码

规范化（`CANON_*`）：`NON_FINITE_NUMBER`、`UNSUPPORTED_TYPE`、`ARRAY_HOLE`、
`CIRCULAR_REFERENCE`、`NON_PLAIN_OBJECT`、`DEPTH_EXCEEDED`、`INVALID_HASH_REF`、
`PYTHON_MIRROR_UNSAFE`。

工件（`AV_*`）：`UNKNOWN_KIND`、`KIND_NOT_IMPLEMENTED`、`UNDECLARED_DEPENDENCY`、
`UPSTREAM_NOT_FOUND`、`UPSTREAM_NOT_ACTIVE`、`INSTANCE_CYCLE`、`IMMUTABLE_CONTENT`、
`ILLEGAL_TRANSITION`、`SCOPE_REQUIRED`、`PIN_BROKEN`。

既有码的含义不得改写；新增码只能追加。

---

## 八、存储（迁移 v71）

| 表 | 作用 |
|---|---|
| `artifact_versions` | 工件登记。身份等式由 CHECK 钉死；内容与创建者由触发器锁不可变；状态由两条触发器保证单调 |
| `artifact_dependency_edges` | 依赖边。库层保证不自指、不悬挂；种类合法性在服务层判 |
| `artifact_invalidations` | 失效审计。影响面 JSON + 其哈希可复算 |

`decision_run_manifests` 追加一列 `compiler_artifact_uid`，把存量清单接入 DAG，
**不新建平行清单表**。

种类邻接表刻意**不**进 CHECK：契约每演进一次就要改一次迁移，代价与收益不成比例。

---

## 九、本规范明确未做的事

1. **未迁移那 53 个文件的既有哈希调用。** 本轮只建立唯一实现并接管清单的三个锚。
   逐处替换会同时改动数十条业务路径的哈希值，属独立轮次；
   在那之前，`canonical-hash.ts` 是**新代码的强制入口**，不是存量的现状描述。
2. **`DECISION_RECEIPT` 仍只有契约没有实体**，属 O5 / W7；
   `MECHANISM_SCHEMA` 已由 H1 登记为全局声明式规范，但七类模板仍是 `SPEC_ONLY`，
   不代表现场已经批准生产公式。`EVIDENCE_SNAPSHOT` 已由 C1 v2 实现。
3. **未做资源级 ACL。** 谁能读写工件版本属 G4。当前 `artifact-version-service`
   不注册 IPC，无渲染层出口。
4. **未接管 `graph_snapshots`。** 该表仍是死表；是否复活由 W6（MOC 图谱版本）裁定。
5. **未做跨语言哈希的实际比对。** 只提供 `assertPythonMirrorSafe` 校验器，
   Python 侧的对应实现留待需要跨语言收据时补。
6. **未回填历史清单的三个锚列。** 历史行的 NULL 是当时的真实状态，
   补一个"今天算出来的版本"进去等于伪造历史证据。
