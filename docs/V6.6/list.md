# V6.6 · 基础能力验证与工艺图谱可视化任务清单

> 文档状态：**已激活**（2026-09-07，经负责人「新开任务、新写一个 list」明确裁定切线）。
>
> **本文件是唯一任务状态源**（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。V6.5 种子数据深度与 ML 能力解锁已完成并归档；[`../V6.5/list.md`](../V6.5/list.md) 仅作历史实现与外部待证边界来源，不再领项。
>
> **编号沿用**：R39 / R47 / R50 / G1 / G2 是 V6.5 遗留未完项，**原编号原样承接**，不重编——V6.5 的完成记录、方案文件与交叉引用都按这些编号写就，重编会把可追溯性打断。
>
> 事实来源：[`../工艺图谱可视化增强方案.md`](../工艺图谱可视化增强方案.md)（G 系列）、[`../V6.5/list.md`](../V6.5/list.md) 的对应完成记录（R 系列前因）。本清单只登记任务与完成门，事实与设计写在方案文件里，两边冲突时以方案文件的实测底账为准。
>
> 实施遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。本清单不预占迁移号、不虚构测试数量、不自动提交或推送。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单完成记录中的数值是不可变证据摘录，不是当前基线，也不得被复制为新的状态事实。

---

## 1. 为什么需要 V6.6

V6.5 收口的是「数据喂得饱、能力门被真实证据顶上去」。经济模块已随 E1/E2 整块下线（动机是**降低基础功能测试面**，不是产品化——见 [`../经济模块暂时下线方案.md`](../经济模块暂时下线方案.md)）。

于是本轮的主题只剩两件，且顺序不能反：

1. **先让基础能力在干净的测试面上真正跑通**——R47 / R39 / R50 三项都是「门或路径从未真正执行过 / 结论不可复现」，它们不解决，后面任何"表现良好"的判断都没有地基。
2. **再把已有能力画到图上**——G1 / G2。工艺图谱当前只画了拓扑、没画判断；三个增强方向的服务端能力**全部已就位**，是纯渲染层工作（零 ML 改动、零迁移、不做 3D）。

V6.5 的 R39 前置链（R45 / R46 已交付）与本轮 R47 是同一条 ML 不确定性线，原样承接。

---

## 2. 四轴状态规则（沿用 V6.5）

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 | 当前全局状态 |
|---|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、夹具字段名 | 逐项推进 |
| 运行时可达 | Electron 真实编排且页面可完成旅程 | IPC E2E、renderer 实点、`pageErrors=[]` | preload 暴露、直接 require service | 逐项推进 |
| 现场验收 | 真实生产环境、真实批次、独立签字 | 现场证据、负责人签字 | `SYNTHETIC_DEMO`/`TEST_SEED` | `NO_FIELD_CONCLUSION` |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门 | release evidence、Authenticode | 本地 build、未签名包 | No-Go |

`✅` 不自动改变其他三个状态轴：仓库门通过只落第一轴，**不得**据此宣称现场可用或可以发布。第三轴与第四轴的结论自 V6.3 起原样继承，本轮不外推。

---

## 3. 任务表

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **R47** | ✅ | **P1** | H5 自适应校准路径**本身不可复现**：修复前空闲两轮逐字节相同，修复后三轮两两相差 28/29 个字段（全部集中在预测期及其下游）。已实测不确定性只在**训练**环节、不在推理环节，故不阻断出包，只阻断 G1 golden 重标定。**现为 R39 前置①的全部内容** | — | TC66-R47-UQ-DETERMINISM | Opus ⚠ |
| **R39** | ✅ | P3 | `test:v62-g1-characterization-online` 是**不在任何链上的孤儿门且早已是红的**：golden 冻结于旧日期，当前缺 `supplement_evidence`/`abstain_reasons`/`applicability_domain`/`uncertainty_decision` 等键，数值、OOD 结果与远离/缺失输入分支均已语义漂移。**禁止盲目刷新 golden**——先归因再决定刷不刷 | R47 | TC66-R39-G1-ONLINE：比对方法由逐下标改按键匹配（假差异 159→38）；四类差异逐类归因后重标定 golden 至 `v62.g1.online.v2`，W-9/W-10/W-11 三条缺陷断言就地升级为 B-5/B-6/B-7 正确行为断言；**反例 A**（摘掉拒答隐藏）exit **1**、golden 22 处偏移，**反例 B**（同改动+绕过 golden）exit **1**、红在 `B-6 拒答时不得再放出可见预测`；时间戳平移 −5 个月探针全快照 0 差异；已接入 `test:v65-heavy` → `verify:nightly` | Opus ⚠ |
| **R50** | ✅ | P2 | `test/domains/h1-quality-gate.js` 用了**未在 `run({...})` 参数里解构、`run-tests.js` 也没传**的 `dbMod`，`dbMod.initDatabase()` 必抛 → 被 `catch` 吞成警告并 `skip`，**SH1 落库往返 + `loadFieldMeta` 整段从未真正执行过**。非 E1 引入；E1 完成记录称「已作为独立任务登记」但当时并未落地，由 2026-09-07 独立复核补立。修复须给「回退后该段确实变红」的双向收据，不得只让它不再打印警告 | — | TC66-R50-SH1-DBMOD | Sonnet |
| **R51** | ✅ | P2 | **CV/OOF 折与最终模型不吃同一份样本权重**：`training.py:1683` 的 CV 折 `xgb.DMatrix(X_t[tr_idx], label=y_t[tr_idx])` 与 `:1763` 的 holdout 回退都**不传 weight**，而 `:1802` 的最终全量模型传 `weight=_w_all`（K-Means 簇子模型 `:1511` 也传）。后果：`metrics.mae/r2`、OOF 残差、Conformal/CQR 区间、H5 自适应校准与模型卡证据全部描述的是一个**未加权模型**，实际上线预测的是**加权模型**——证据链与被评估对象不是同一个模型。R47 归因时实测坐实（未加权工件四轮逐位不变、加权 booster 每轮都变），非 R47 引入，也不由 R47 修复 | R47 | TC66-R51-FIT-WEIGHT-PARITY | Opus ⚠ |
| **R52** | ✅ | P2 | ①**负责人 2026-09-08 裁定走路径 A**（修生成器时序缺陷：准入判断改读 DB 已定案的 `data_quality_grade`，不读内存快照 `batch.grade`），**已按裁定修复并给出反例双向收据**。**同批裁定把 `expectedPredictionObservations` 由 800 上调至 820 留冗余**——这不是「为过门调数字」：调门槛（800→798）会放宽验收标准，调生成量是给夹具留余量，验收门槛一个字不动。②已交付。原文：**`test:v65-heavy` 链上两处既存红**（R47 收口时实测，均已用 `git stash` 把 `training.py` 退回 HEAD 复跑、两次报同一个数，**确认与 R47 无关**）。②**已修复**：`test/v65-r41-evidence-mv-coverage.js` 的夹具生成子进程缺 `NODE_ENV=test`/`COGNIPLANT_TEST_ML_SERVICE_URL`/`COGNIG_ECONOMICS` 三处前置声明，比照同链 `v65-s3-timeline.js` 等门接入 `helpers/v65-ml-contract-stub` 与显式经济开关，`npm run test:v65-r41-evidence-mv` 现实测 exit **0**。①**已修复**：`trust_score` 有效样本 798<800 不是语料量不足，而是 `seedFactoryService.createPredictionObservations()` 用**建批次时的内存快照** `BatchRef.grade` 做 A/B 准入判断，晚于它执行的 R24 质量缺陷注入会经 `batchLineageService.refreshQualityGrade()` 把某批次的**数据库真实等级**改判为 D、但不回写内存快照，导致 2/800 条预测观测挂在事后被判 D 级的批次上，被 `ml-readiness-service` 的实时口径正确剔除。改用与 `ml-readiness-service` 完全一致的实时 DB 查询（`status='confirmed' AND data_quality_grade IN ('A','B')`）后 `test:v65-s3-s5-corpus` 实测 exit 0，`trust_score.effective_sample_count=820`（零损耗）；反例（`git stash` 摘除修复）复现原始 798/exit 1，逐位一致 | — | `test:v65-r41-evidence-mv` 已绿；`test:v65-s3-s5-corpus` 实测 exit 0（`effective_sample_count=820`），反例 exit 1 双向收据齐全 | Sonnet |
| **R53** | ✅ | P3 | **评分口径是否该随权重（R51 明确剔除的那一半）**：R51 只把**拟合**改成同口径，**评分与 conformal 分位数仍不带权**（已写进 `metrics.sample_weighting.metric_weighted=false`）。于是 `mae/r2` 回答的是“在**历史混合分布**上的平均误差”，而使用方想知道的是“在**未来（≈最新制程）**上的误差”。升级需要加权 conformal（有独立的覆盖率论证）与加权评分两套方法，**是另一个命题、不是 R51 的工作量切割**；在它落地前，任何“区间覆盖 90%”的对外叙述都只对历史混合分布成立。**负责人 2026-09-08 裁定走方向 D：不加权，改按时间窗分层报告。** 复用 `build_mondrian_calibration(y, lower, upper, groups, …)` 已有的分组能力——把「最近 N 个月」当作一个 Mondrian 组即得近期覆盖率，评分同理分层报告最近 3/6/12 个月的 MAE/R²。**组内仍是标准 split conformal**，`finite_sample_quantile` 的有限样本性质原样成立，**覆盖率保证不退化**；组样本不足时沿用既有 `min_group_n` 与 `select_margin` 的回退全局逻辑，**这是现成机制的延伸，不是新建校准框架**。**明确否决的两条**：①只加权评分不动 conformal——评分报「近期误差」而区间仍是「历史覆盖」，两个数字互相打架，制造新的不一致；②weighted conformal（Tibshirani 2019 covariate shift）——它要求权重是**似然比** `w(x)=dP_test/dP_train`，而时间衰减 `exp(-λd)` 是启发式、不是任何两个分布的似然比，硬套会把「精确有限样本」保证退化成依赖**无法验证的漂移假设**的近似，**花高成本买到比现状更弱的保证**。`metric_weighted=false` 保持不变，但其含义须在报告与 UI 上写成人话 | R51 | TC66-R53-WINDOWED-METRICS | Opus ⚠ |
| **R54** | ✅ | P3 | **CV 折早停与全量模型固定轮数，估计器仍不同一**：`training.py` CV 折用 `early_stopping_rounds=20`（上限 200）、holdout 用 15（上限 100），而最终全量模型**固定跑满 200 轮且不早停**。这是与 R51 同型的第二条估计器身份缝：早停轮数由验证折决定，而同一批验证折行的残差又被当作 conformal 校准集（轻度泄漏）。R51 已把权重口径对齐，本条尚未度量，**不得先写结论** | R51 | TC66-R54-BOOST-ROUND-PARITY | Opus ⚠ |
| **R55** | ✅ | P3 | **上线模型固定 200 轮在低信噪比数据上过拟合**：R54 实测（160 条噪声主导语料）五折里，21–49 棵树的模型验证 MAE **每一折都低于** 200 棵的模型（3–12%），且固定 200 轮的 R² 为负（输给均值基线）——上线模型本身缺正则化。难点：任何给全量模型早停的做法都要切一块验证集，而那批行会泄进部署模型，需要不泄漏的方案（嵌套切分或独立保留集）并重定义验收口径。**负责人 2026-09-08 裁定走方向 C：CV 折早停取代表轮数，最终模型用该轮数全量训。** 具体形状：每折早停得 `best_iteration` → 取中位数作代表轮数 → **最终模型用这个轮数在全量上训**。**不得只给 CV 加早停而最终模型仍固定 `XGB_BOOST_ROUNDS=200`——那正是 R54 已定案的「估计器不同一」，换个位置重犯**。轮数选择用了折内验证信息，报告的 CV 性能对此**轻微乐观，必须如实写进 `metrics`**（照 R51 的 `sample_weighting.metric_weighted` 成例）。**同批立一条与选型无关的验收口径：模型必须打败均值基线（R² > 0）才允许上线**——固定 200 轮当前 R² 为负，即比「永远预测平均值」还差，这种模型不该进部署。**明确否决的三条**：①嵌套 CV（160 条语料嵌套切分后每份太小，成本 ×折数²）；②独立保留集早停（160 条切 15% 仅得 24 条，太少且白扔 15% 数据）；③只加正则化不早停（调参本身仍需验证，回到同一问题）。**必须防的误读**：21–49 棵树即够说明该语料信噪比本就低，修完 R² 可能只从负数变成略正——那是数据的问题不是算法的问题，**不得把「早停修好了」当成「模型可用了」**，上面那条验收口径正是拦这个的 | R54 | TC66-R55-BOOST-EARLYSTOP | Opus ⚠ |
| **R56** | ✅ | P3 | **holdout 回退段不可达**：`training.py` 的 `if target not in metrics:` 整段永远进不去——CV 不可用时，前一个 `not validation_info['available']` 分支已经把 `metrics[target]` 填上了。R54 实测四种配置（`n=7`/`n=9` 触发“有效样本<10”、`time_rolling` 缺字段、`n=120` 正常）**没有任何一种**产出 `validation_mode:'holdout'`。与 R50 同类：要么接进链并给“回退后确实变红”的双向收据，要么按退役流程删掉，不得继续当作“安全网”放着 | R54 | TC66-R56-NO-SILENT-HOLDOUT-FALLBACK | Sonnet |
| **R57** | ✅ | P3 | **GBK 控制台会吞掉 ML 训练日志的真实内容**：`training.py:773-774` 的样本不足提示含 `R² ≥ 0.7`，`²` 是 `\xb2`，在 Windows 默认 GBK（cp936）控制台下 `print` 抛 `UnicodeEncodeError: 'gbk' codec can't encode character '\xb2' in position 35`，真实提示被吞、只留一段 traceback。2026-09-08 独立复核跑 `test:v66-r47-uq-determinism` 时实测复现三次（门本身 exit 0、6/6，**门看返回值不看日志所以不受影响**）。危害在排障：训练真失败时错误信息同样打不出来，与 [[swallowed-sidecar-diagnostics]] 同型。修法是给日志出口统一设 `errors='replace'` 或强制 UTF-8，**不是把 `R²` 改成 `R2`**——那只挪走这一处，下一个非 GBK 字符照样炸 | — | TC66-R57-LOG-ENCODING | Sonnet |
| **R59** | ✅ | **P1** | **R52① 的连带伤：主链被打红。** `test/v65-s2-seed-entry.js:56` 硬断言 `keyCounts.predictions === 800`，而 R52① 按裁定把 `expectedPredictionObservations` 由 800 调到 820（给 `trust_score` 门槛留冗余）后，该门必然判红；它挂在 `test:v65-light` → `verify:body`，**所以整条主链是红的**。R52 按分级验证只跑了专项门与 `build`、未复跑完整 `verify`，这条连带伤直到 2026-09-08 复核补跑主链才暴露——**改共享数据契约（生成量）时下游可能有硬编码断言，分级验证的"C 级上界"在这里不够**。**修法不是把 800 改成 820**（下次再调又红），而是让断言引用 `readPlan()` 得到的权威计划：`assert.strictEqual(first.keyCounts.predictions, plan.expectedPredictionObservations, …)`，守的是"落库数必须等于计划声明数"这个能力，计划改了断言自动跟随。**已普查全仓库：硬编码该量的断言只此一处**，其余（`service.ts:2675`）均已引用 `plan.expectedPredictionObservations` | R52 | `test:v65-s2-seed-entry` 实测 exit 0（`predictions=820` 与计划一致）；**反例**把生成器循环改为 `plan.expectedPredictionObservations - 1` 并删 `tsbuildinfo` 重编译后实测 exit **1**，报错原文 `S2 预测观测行数必须等于生成计划声明的量（计划=820，实得=819）`；恢复后源码字节级还原、dist 回读残留补丁 0、门复绿 exit 0 | Opus（复核方补修） |
| **R58** | ✅ | P3 | **`ml/tests/` 整目录是不在任何链上的孤儿门，且已经是红的**：`ml/tests/test_v55_validation.py` 在 HEAD 版源码上就 exit **1**（R53 收口时顺带实测，已用 stash 把 `training.py`/`conformal.py` 退回 HEAD 复跑坐实与 R53 无关）。根因是**后来的收紧让旧夹具失效**：`test_isolated_conformal_metadata` 用 `validation_group_field='batch_code'`，而 `set_schema` 已改为 `group_batch` 必须用真实 `_production_batch_id`，于是 `configured['ok']` 恒假。`package.json` 与 `scripts/` 里**没有任何一处**引用 `ml/tests`，所以这条红从未被任何门看见。与 R50/R39 同类：要么接进链并给"回退后确实变红"的双向收据，要么按退役流程删掉，**不得继续当作"还有 Python 侧测试"放着**。先普查该目录还有多少个同类文件，不要只修被点名的这一个 | — | TC66-R58-ML-TESTS-ORPHAN | Sonnet |
| **G1** | ✅ | P2 | **工艺图谱可视化 · 不确定性上图与视觉语义冻结**：把预测区间与 OOD 投影到测点绑定的节点上（区间宽度须按字段量程归一化，否则跨量纲不可比）；复用既有 `graph:getDataOverlay` 的投影路径与实体 ACL，**不得绕过**。同时冻结 G2 只读的视觉契约。**零 ML 改动、零迁移、不做 3D、不引入自动布局**。规格见 [`../工艺图谱可视化增强方案.md`](../工艺图谱可视化增强方案.md) §2、§6 | — | TC66-GRAPH-VIZ-1 | Opus ⚠ |
| **G2** | ✅ | P3 | **工艺图谱可视化 · 影响传播点亮与物料流桑基化**：以节点/测点为锚点调既有 `graph:rootCausePath`，沿路径高亮下游并标注效应量、滞后与证据来源；边宽流量升级为桑基带（**只改边绘制，不动节点位置**）。三条红线见方案 §1：**不得把统计关联画成已验证因果**、**动画必须有静态回退**、**CSP 禁内联**。field→node 未落图的边必须显式列出，不得静默丢弃 | G1 | TC66-GRAPH-VIZ-2 | Sonnet ⚠ |
| **R60** | ✅ | P2 | **发布链的四类缺陷全部只有 `verify:release` 会碰到，日常门禁全绿也照样坏着**。2026-09-08/10 出包时连爆两个（另两个是 2026-08 的旧账）：①`readRepoInputs()` 拿工作区**原始字节**比 blob 原始字节，`core.autocrlf=true` 的机器上检出把 LF 换成 CRLF，以 LF 入库的 `package.json`/`package-lock.json` 必然不等，于是**完全 clean 的工作树被判成与 HEAD 不一致**——同一份内容 `git status` 说 clean、这道门说不一致，**门的结论取决于机器的 git 配置**；②`copyTrackedModels()` 把仓库里已跟踪的信任清单一并拷进 staging，`generateTrustManifests()` 用 `'wx'` 独占写必撞 EEXIST；③发布器经 `.cmd` 包装器起子进程（Node 20+ CVE-2024-27980 缓解 → EINVAL）；④`build.extraResources` 里的 `_comment` 键让 electron-builder 在配置校验阶段整体失败。①②都是**在隔离环境冻结完侧车（约 2 分钟）之后才炸**，代价极高。修法：①②各提一个纯函数（`workingMatchesCommittedBlob` / `stagingModelPaths`）——判据不变、只去掉环境依赖，`git hash-object` 折算 blob id 正是 `copyTrackedModels()` 一直在用的写法；③④为静态探针且**必须放过注释里的历史说明**（那几行是唯一线索）。**不新建门**：四段反例直接长进既有 `test:p0-e-release`，它本就挂在 `verify:body` 与 `ci:pr` 上 | — | `node test/p0-e-ml-artifact-manifest.js` 实测 exit **0**（6 files / 27 hashed deps）；**四条反例逐条注入**：①退回裸字节 exit **1**（红在「CRLF 检出的工作区文件必须仍判定为与 HEAD 一致」）、②摘掉清单过滤 exit **1**、③塞回 `.cmd` 子进程 exit **1**、④`build` 加 `_comment` exit **1**；恢复后三个源文件**字节级还原**、门复绿 exit 0。夹具用**真实 `git checkout`** 造 CRLF 工作区（手写 CRLF 只会复现「脏工作树」而非本缺陷），并断言 status 仍为 clean；探针自带自检（认得出坏样本、放得过注释）；②另断言仓库确实还跟踪着信任清单，前提消失时报错而不是静默恒真。**正式包 `release/1.1.5-dc6da288b984` 与现场功能测试包 `release/fieldtest-20260908` 均已出包**（前者走完整发布门，未含 `seed-db`；后者含语料、未签名） | Opus |

- 模型建议列的 `⚠` 表示触及鉴权、IPC 契约、数据库或证据链语义，**必须由具备该边界判断力的模型主导，不得下放给机械编辑代理**。
- 领项前先在本表占位（改状态列），完成后在 §4 追加完成记录。只读调查、解释与审查不占任务状态。
| **R61** | ✅ | **P1** | **启动期致命失败在现场不可自助取证**：全新装的现场功能测试包弹出「数据库初始化或迁移失败，应用未启动」，弹窗**只有结论**——没有失败阶段、没有错误原文、没有日志路径。更硬的一层：日志目录名跟着 `app.getName()` 走（改名前是英文包名 `chemical-process-decision-client`、改名后才是「工智策」），按产品名去找日志的人必然一无所获，而 `logger.ts` 把写日志的异常整个吞掉，**「日志里没有」从来不等于「没写」**。于是一次本可现场自助定位的故障只能靠转述弹窗原话，耗掉数轮往返。修的是**故障现场的可取证性**，不是文案：弹窗必须同时给出①失败阶段②错误原文③日志文件绝对路径④数据目录与库文件绝对路径⑤一条可直接执行的自助判据（换 `--user-data-dir` 启一次），并给不用打字就能打开日志目录的按钮。**不新建门**：断言接进既有 `test:v64-a1-product-identity`（同属产品身份／数据目录面，且已挂在 `test:quality-gates`） | — | `test:v64-a1-product-identity` 实测 exit **0**（17/17，新增 4 项）；**五条反例逐条注入均 exit 1**，详见 §4 | Opus |
| **R62** | ✅ | P2 | **安装向导的默认目录暴露开发内部包名**：客户看到的是 `C:\Program Files\chemical-process-decision-client`。根因在 electron-builder 的 `getWindowsInstallationDirName()`——只有 `productFilename` 匹配 `/^[-_+0-9a-zA-Z .]+$/` 时才用产品名做目录，中文产品名一律回退到 `package.json` 的 `name`，**与包新旧无关**（本轮出的 1.1.5 现场包实测同样如此）。负责人 2026-09-10 裁定走 ASCII 可执行名：`build.win.executableName='CogniG'` → 目录与主程序均为 `CogniG`，而安装包文件名、快捷方式、窗口标题、**userData 目录**仍是「工智策」。同时避开中文安装路径给 ML 侧车与 Python 带来的编码风险（见 R57 的 GBK 教训）。**不新建门**：断言接进 `test:v64-a1-product-identity` | — | `test:v64-a1-product-identity` 实测 exit **0**（20/20）；**三条反例**逐条注入均 exit 1；探针包实测主程序已为 `CogniG.exe` | Opus |
| **R63** | ✅ | **P1** | **测试残留的合成工艺目录被原样打进现场包，其中两个还带真实模型资产**。在线 ML 的门（S64 / S120 / p6iso / SGX6 / SMT1 等）按 `<用例码>_<13 位毫秒时间戳>` 建一次性工艺，收尾调的 `clearMLData()` **清数据不删目录**——2026-09-10 实测 `ml/models` 下 254 个目录里 **252 个是这样堆出来的**（每跑一轮门再新增约 10 个）。`.gitignore` 早有 `ml/models/*_<13位>/` 规则把它们挡在版本控制外，所以长期没人看见；**但打包这一侧从来没有对应过滤**，当天出的现场包把 252 个目录连同 `p6iso_a_…552796`(10 文件)/`p6iso_b_…552796`(13 文件) 两个**带真实 `.pkl` 的目录**一并打进 `resources/cognig-ml-release/ml_models/`，还写进了信任清单——现场读起来就是「随包支持这两个工艺」，是**包内容不实**，不只是目录脏。修法三层：判据只写一处（新增 `scripts/synthetic-model-dirs.js`，与 `.gitignore` 同源）、打包侧在 staging 副本上剔除并就地复验（留一个即硬失败）、测试侧收尾清理并把没清干净计入失败项（不接这层，清了还会再堆） | — | `verify` 实测 exit **0**（1189/0/21，收尾「已清理 21 个合成工艺目录」）；**两条反例**分别 exit 1；旧包已作废重出 | Opus |
| **R64** | ✅ | **P1** | **legacy 基线把「表数 > 0」当成「这是 v1 之前的老库」，于是任何在 stamp v1 之前被打断的现代库都被永久打砖**。现场功能测试包连续多次启动失败，每次同一条 `no such table: process_metric_definitions ← ALTER TABLE …`——那是 Phase 5 clean-cut 时基线自己 DROP 掉的四层模板表，现代 schema 根本不会再建。判据只要看见有表就进严格模式，缺表即非幂等错误 → 整包回滚 → 硬停，**该库此后每次启动都同样失败、永不自愈**。已本机复现（建完 `createCoreSchema` 不 stamp → 下次 `migrateOldTables` 抛出与现场逐字相同的错误）。同轮修两处同源缺陷：②A1/A2 搬家白名单只含 `chemical-decision.db`，**不含 `-wal`/`-shm`**，而本仓库的库全程 WAL 模式——只搬主库会把未 checkpoint 的已提交事务留在原地，库照常打开、内容悄悄退回上一次 checkpoint；旧目录也因此 `rmdir` 不掉。③`target_in_use` 兼管"旧目录只剩残留"，于是搬迁成功后每次启动都打"新旧目录各自都有主库"，而旧目录里没有库——排障会被引向一个不存在的第二个库。**顺带**：守这个场景的既有断言是恒真的（见完成门） | — | 完整 `npm run verify` 落盘 exit **0**（主回归 1171/0/37；`TC64-MOVE-SAFETY` 7/0、`v64-a1-product-identity` 22/0 均在链内）；**三条反例逐条注入均 exit 1**，退回表数判据那条让 `R64-A④` 复现出现场原文；三处源码字节级还原、dist 回读无残留补丁 | Opus ⚠ |

| **R65** | ✅ | **P1** | **随包语料植入把"绝不覆盖客户数据"这条正式包纪律套在了一次性演示包头上，代价转嫁给现场**。`seedBundledDatabaseIfAbsent()` 只要在主库位置看到 `.db`/`-wal`/`-shm` 任一痕迹就整体放弃植入——对正式包完全正确，但功能测试包装到用过的测试机上同样被这条挡住：装完得到的是**那台机器原来那个库**，随包语料一个字节没进去，于是文档里给的 `v65_seed_admin` 在那台机器上根本不存在。而 `auth:login` 对「用户名不存在」和「密码不对」**返回同一句**「用户名或密码错误」（防用户名枚举，故意的），现场看到的现象就是**密码错**，唯一出路是人工 `rmdir %APPDATA%\工智策`。R64 收口时我还明确写过"坏机器直接装上去、不需要先删任何东西"——**那句只对"能起来"成立**，与"有语料"是两件独立的事，两者写在一起把负责人坑掉一轮。修的是**包要自己收拾残留**，不是补文档：判据改按**包的身份**分流（`resources/seed-db/` 在不在，该边界由 `electron-release-config.js` 的双向 fail-closed 闸保证不可绕过），带语料的包自检语料落款、不一致就自动清残留并重植；同轮清掉三类会串味的残留（旧库三件套、指向旧库的 `db-snapshots`、会让随包模型植入整段跳过的 `ml/models`）。清理必须可回滚：搬迁中途失败要整体退回并放弃植入，绝不留下「新主库 + 老归档库」 | R64 | 完整 `npm run verify` 落盘 exit **0**（主回归 1171/0/37，与 R64 那轮逐位一致）；新门 `test:v66-r65-seed-reseed` 13/0 且已接进 `test:quality-gates` → `verify`；**五条反例逐条注入均 exit 1 且红在指定断言上**，详见 §4 | Opus ⚠ |

| **R66** | ✅ | P2 | **卸载只删程序、不给清数据的选项**，于是每台用过的机器卸载后仍留 1.2 GB 以上（202 MB 主库 + 最多约 1 GB 滚动快照 + ML 模型 + R65 的 `superseded-*` 封存目录），且"回到出厂状态"没有正规途径，只能教人手工 `rmdir`——正是 R65 刚否掉的那种"把绕过步骤交给用户"。负责人 2026-09-11 提出。**必须同时讲清它不能替代 R65**：卸载器只在"先卸载 + 主动勾选"时起作用，而直接覆盖安装根本不经过它；两者解决的是不同的事。落地为 `build/installer.nsh`（`customUnWelcomePage` 放复选框、`customUnInit` 初始化选择位、`customUnInstall` 执行），三条约束：①**默认不勾**——本脚本被正式发布包共用，删除不可撤销；②**必须覆盖 A2 重定向后的数据目录**——只删默认目录会让用户以为清干净了而真实数据原封不动，比不删更糟，为此应用每次启动在默认目录写一行纯文本 `uninstall-data-dir.txt`（NSIS 无 JSON 解析，让它去反转义 `C:\\Users\\…` 必然出错）；③文案不得写"彻底删除"——`perMachine=false`，删得到的只有当前 Windows 用户的 `%APPDATA%` | R65 | TC66-R66-UNINSTALL-WIPE | Opus ⚠ |

---

## 4. 完成记录

> 每项完成后在此追加一节：交付范围、落地要点、**反例逐条实跑收据**（回退后必须真红）、实测门与退出码（**单独落盘后回读**）、剔除范围、四轴声明。
>
> 纪律提醒：后台任务通知报的退出码是外层复合命令的，会撒谎——只认自己写盘的那个数。Windows 上验证 Electron 测试须用 `spawnSync(require('electron'), …)`，PowerShell 直接跑会拿到空日志加假 exit 0。

### R66 · 卸载不提供清除用户数据的选项（2026-09-11，Claude Opus 5 / 高推理强度）

**由来**：负责人在 R65 交付后提出「卸载时能彻底删除用户数据的选项，是不是就能避免这种问题」。**答案是"值得做，但不能避免"**，这一条必须写在最前面，否则会被误读成 R65 多余：卸载器只在「先卸载 + 主动勾选」时生效，而实际发生的、也是最常见的动作是**直接覆盖安装**，根本不经过卸载器。两条各管各的——「装完一定是本包语料」由 R65 无条件兜住；R66 管的是「卸载后不留 1.2 GB 垃圾」和「回到出厂状态有正规途径」。

**交付范围**：`build/installer.nsh`（新增）、`package.json` 的 `nsis.include`、`src/main/data-location.ts` 的 `writeUninstallDataDirHint()` 与 `UNINSTALL_DATA_DIR_HINT_FILE`、`src/main/index.ts` 的调用点、`test/v66-r66-uninstall-wipe.js`（新增，已接入 `test:quality-gates` → `verify`）。

**三条设计约束（都不是可选项）**：

1. **默认不勾选。** 本脚本被**正式发布包共用**（`electron-builder-release.cjs` 展开 `packageJson.build`），面对的是真实客户数据，删除不可撤销。
2. **必须覆盖 A2 重定向后的数据目录。** 只删 `$APPDATA\工智策` 的话，被搬到别的盘的真实数据（可能几百 GB）原封不动留着，而用户以为清干净了——**比不删更糟**。判据不能让 NSIS 去解析 `data-location.json`：NSIS 无 JSON 解析能力，只能做字符串查找，而其中的路径是 `C:\\Users\\…` 的双反斜杠转义形态，反转义写错一处就会去删一个不存在的路径或删到别处。改为应用每次启动在默认目录写一行**纯文本绝对路径** `uninstall-data-dir.txt`，卸载器 `FileRead` 直接可用。
3. **文案不得写"彻底删除"。** `perMachine=false`，卸载只以当前 Windows 用户身份运行，同机其他账户的数据删不到。

**三条 NSIS 实测坑（每条都真炸过一次，已各配一条防复发断言）**：

| 坑 | 现象 | 修法 |
|---|---|---|
| 文件作用域的 `Function` | 本文件被 include 在 `MUI2.nsh` **之前**，`nsDialogs`/MUI 宏尚不存在 → `!include: error in script ... on line 36`，整包构建失败 | 两个页面函数写进 `customUnWelcomePage` 宏体内（宏体是插入时才解析） |
| `${un.TrimNewLines}` | 属 `TextFunc.nsh`，而模板没有 `!include TextFunc.nsh` | 手写去尾 CR/LF 循环 |
| 裸 `Var` | 安装器那一遍不插入 `un*` 宏 → `warning 6001: Variable ... not referenced`，而 electron-builder **把 NSIS warning 当 error** | `!ifdef BUILD_UNINSTALLER` 圈起来 |

**端到端实测（真实安装器 + 真实卸载器，不是静态断言）**：

夹具刻意包含三类目标：默认数据目录、**被 A2 重定向到别处的数据目录**（提示文件指向它）、A1 改名前的旧目录。

| 分支 | 默认数据目录 | 重定向数据目录 | 改名前旧目录 |
|---|---|---|---|
| **A 默认卸载**（不设环境变量） | 保留 ✓ | 保留 ✓ | 保留 ✓ |
| **B 选择清数据**（`COGNIG_UNINSTALL_DELETE_DATA=1`） | 已删 ✓ | 已删 ✓ | 已删 ✓ |

落盘收据 `R66_UNINSTALL_TEST_EXIT=0`。**A 与 B 互为反例**：同一个安装包上 B 证明删除能力确实存在，A 才不是恒真的——这一点有过教训，见下。

**过程中发现并纠正的两个自身错误（如实登记）**：

- **恒真的"通过"**：第一轮 A 通过、B 失败。查出根因是**我测的安装包构建于 `customUnInit` 写入之前 30 秒**（`installer.nsh` mtime 15:14:25 vs 安装包 15:13:55），包里压根没有删除能力——**于是 A 的"保留数据"是恒真的**，它什么都没证明。重新出包后两条才都成立。判据仍是那条老规矩：[[vacuous-assertions-on-unforced-paths]]「回退（或这次是：尚未落地）后这条还绿吗」。
- **探针把注释当违规**：静态门第一版断言"不得出现 `${un.TrimNewLines}`"时全文正则命中了**我自己写在注释里的那句警告**（那行是这个坑的唯一线索，必须留着），探针恒红。改为先剥 NSIS 注释再匹配。与 V6.6 R60「探针必须放过注释里的历史说明」同型。

**另两处实测事实**：卸载器文件名是 `Uninstall CogniG.exe`（跟 R62 定的 ASCII `executableName`，不是产品名）；Git Bash 的 MSYS 路径转换会把 `/S`、`/D=` 改写成 Windows 路径，安装器收到垃圾参数后弹图形向导干等（卡死过一次），脚本需 `MSYS_NO_PATHCONV=1`。

**安全纪律**：本机 `%APPDATA%\工智策` 有 782 MB 真实数据（含 198 MB 活动库）。整个测试**先把它 rename 封存、用假夹具当靶子、trap 里改回**，全程只用 rename 不删真数据；中途有一次脚本被杀导致 trap 未执行，已核对"假夹具 4 KB / 封存 782 MB 含主库"的身份后手工恢复，最终 `du -sh` 复验 782 MB、主库与 `-wal` 均在。

**实测门与退出码（单独落盘后回读）**：`TC66-R66-UNINSTALL-WIPE` 15/0；完整 `npm run verify` 见下方收据行；出包 exit `0`，NSIS 零 warning。

**剔除范围（给实质理由，不给工作量理由）**：**GUI 复选框本身没有做自动化点击**。两条入口（复选框 / 环境变量）写入的是**同一个** `$GzcWipeChoice`，被**同一段**删除逻辑消费，静态门断言了这一点（`R66-B③` 断言所有 `RMDir /r` 都排在 `$GzcWipeChoice == "1"` 之后）；驱动 NSIS 向导点击需要引入 GUI 自动化依赖，而它能多证明的只有"点击事件确实改写了那个变量"这一段。如实登记为未自动化覆盖项，不声称已验证。

**四轴声明**：仓库实现/测试轴 ✅。运行时可达轴 ✅（真实安装器 + 真实卸载器双分支实测）。**现场验收轴仍为 `NO_FIELD_CONCLUSION`、发布批准轴仍为 No-Go**（未签名功能测试包），本轮不外推。

**同轮出包**：`release\fieldtest-20260911-r66\工智策 1.1.5 现场功能测试包-未签名勿发布-20260911-卸载可清数据.exe`，349.7 MB，sha256 `e31fd057c5eafd05ee63fe164a5fdf36c43ba425e356eaee520eb12ca1258398`，`NotSigned`。上一版 `fieldtest-20260910-r65` **保留未删**（功能正确，只是没有卸载选项）；`fieldtest-20260910-r64` 此前已因带缺陷而删除。

### R65 · 随包语料植入把正式包纪律套在一次性演示包上，清残留的代价转嫁给现场（2026-09-10，Claude Opus 5 / 高推理强度）

**触发**：负责人拿 R64 那份现场功能测试包装到测试机上，登录页输入文档给的 `v65_seed_admin` / `V65SeedAdmin@2026!` 报「用户名或密码错误」，直接问"密码错误？"。

**归因（不是密码问题）**：随包语料里那五个账号的哈希逐个跑 `argon2Verify` 全 `true`、错口令对照 `false`、`user_version=95`、97 字节真 Argon2id 编码串——**语料没问题**。真实链条是：

1. `seedBundledDatabaseIfAbsent()` 在主库位置看到 `.db`/`-wal`/`-shm` 任一痕迹就整体放弃植入。目标机装过旧版本 → 有库 → 语料一个字节没进去，装完运行的是**那台机器原来那个库**。
2. `auth:login` 对「用户名不存在」和「密码不对」**返回同一句**「用户名或密码错误」，并给不存在的用户名补跑一次等量 Argon2（防用户名枚举 + 防响应时差，**是有意设计**）。于是"账号不存在"在界面上与"密码打错"完全不可区分。
3. 唯一出路是人工 `rmdir %APPDATA%\工智策`。而 R64 完成记录里我明确写过"坏机器直接装上去、不需要先删任何东西"——**那句只对「能起来」成立**，与「有语料」是两件独立的事。两者写在一句话里，把负责人坑掉一轮。

**负责人裁定**：「不应该让我手动去删，而是你这个安装包应该能自己检测把这些问题残留自己排除删除了」。按此重做，不是补文档。

**落地**：判据从「目标机有没有库」改为「**这个包是什么包**」。

- 新增 [`../../src/main/seed-db-residue.ts`](../../src/main/seed-db-residue.ts)：判据与残留清理的唯一入口，**不导入 electron**（版本号与目录全部由调用方传入），因此可被门直接 `require` 并用临时目录逐分支逼出来。`bootstrap.seedBundledDatabase()` 只负责**执行** `planSeedDatabaseAction()` 返回的计划，不再自行推断——避免重犯 R64 那类"同一个身份判据两处不一致"。
- **分流边界可证、不靠约定**：`resources/seed-db/` 不存在（干净包 / 正式包）→ 立即返回，一个字节都不碰目标机的库，**行为与 R65 之前完全一致**。敢这么分流是因为 `electron-release-config.js` 已有双向 fail-closed 闸（按 `to`、按 `from` 各一条，`package.json` 另一条，反例长在 `test:p0-e-release`），发布配置**不可能**携带 seed-db。
- **落款判据**：数据目录写 `.seed-db-origin.json`，记随包主库的 size + 出包 mtime（`COGNIG_FIELD_TEST_EPOCH` 把包内 mtime 固定成确定值，正是 `source_date_epoch` 的本意）+ 应用版本，三个信号都免费、不必哈希 200 MB。**局限已如实登记**：三者全同而内容不同的语料会被认成同一份。落款一致**且主库确实在**才跳过——只认落款的话，人工删库留落款的机器会被判成"已植入"然后以空库启动。
- **清理四类残留**：旧库三件套 + 归档库搬进 `superseded-<ISO 时间戳>\` 封存（不直接销毁，可回查，只保留最近 1 份）；`db-snapshots\` **直接删**（那是正被换掉那个库的快照，留着白占约 1 GB，且"从快照恢复"会把旧库整个复活，比没用更糟）；`ml\models\` 一并封存（旧模型目录会让随包模型植入**逐目录跳过** → 现场表现是"ML 起来了、一加载正确模型就被拒"）。
- **两条顺序不变量**：① 每个库的 `-wal`/`-shm` 排在 `.db` **之前**——"主库已走、WAL 还在"会让新植入的主库配上一份陌生 WAL，那是 SQLite 唯一会静默读出错乱状态的组合；② **先做全部"搬"、再做全部"删"**——删不可回滚，必须等所有可回滚步骤都成功之后才动手。搬迁中途失败则整体退回并抛错，调用方据此放弃植入，绝不在半清理状态上植入新库。
- **逃生阀** `COGNIG_KEEP_EXISTING_DB=1`：行为退回 R65 之前（保留已有数据、跳过植入），日志打 WARN 明写后果「演示账号不会存在，登录会报"用户名或密码错误"」。全新机器上该开关不阻止植入（没有数据需要保护）。
- 顺带把 `db-snapshots` 这个第三处字面量收敛到 `user-data-layout.SNAPSHOT_DIR_NAME`（搬迁白名单、`database._dbSnapshotDir()`、R65 清理三处同源）。

**新门**：[`../../test/v66-r65-seed-reseed.js`](../../test/v66-r65-seed-reseed.js)，13 项，已在 `package.json` 定义 `test:v66-r65-seed-reseed` 并接进 `test:quality-gates` → `verify`（**新门不接链等于没有**）。

**反例逐条实跑收据**（回退实现后必须真红，且**必须红在指定那一条断言**——不是"抛了错就算过"）：

| 回退的实现 | 退出码 | 红在哪一条（报错原文摘录） |
|---|---:|---|
| ① 恢复「主库位置有痕迹就整体放弃」= 缺陷原状 | **1** | `R65-A③`：`装到用过的机器上必须自动重植；判成 skip_same_origin 就是现场那条"演示账号不存在"缺陷`（另连带 A⑦/A⑧/A⑩/A⑪ 共 5 条转红） |
| ② 摘掉「落款一致还须主库真的在」这个合取项 | **1** | `R65-A⑤`：`落款在、库不在时必须重植；判成 skip_same_origin 会让应用以空库启动` |
| ③ 把 `['-wal','-shm','']` 颠倒成 `['','-wal','-shm']` | **1** | `R65-A③`：`主库的 -wal 必须排在 .db 之前（实得 wal@1、db@0）` |
| ④ 把不可回滚的删除提到搬迁之前 | **1** | `R65-A⑪`：`清理失败时快照池必须仍在——"删"必须排在所有"搬"成功之后` |
| ⑤ 摘掉清理失败的回滚循环 | **1** | `R65-A⑪`：`回滚后 chemical-decision.db 必须回到原位` |

四条反例只红 1 项、①红 5 项，逐条核对过红态里哪些条目仍是 ✓（不只看总数变了）。恢复后 `src/main/seed-db-residue.ts` **sha256 字节级还原**（`a2f6bdef…09bfa` 前后一致），删 tsbuildinfo 重编译后 dist 回读确认无残留补丁（`mainExists` 在位、WAL 顺序为 `['-wal','-shm','']`），门复绿 13/0。

**夹具前提断言**（防恒真）：A① 断言夹具确实造了一个"有库的目标机"；A⑤ 断言落款在、主库不在；A⑦ 断言确实读到了旧落款。A⑪ 用**在封存落点预置非空目录**的办法让最后一步 `rename` 必失败，逼出回滚路径——而不是靠 mock。

**实测门与退出码（单独落盘后回读）**：完整 `npm run verify` exit **0**，主回归 `通过 1171 / 失败 0 / 跳过 37`，与 R64 那轮逐位一致（37 跳过全是 `ml_server 离线` 的段级跳过，环境性，非回归）。`TC66-R65-SEED-RESEED：13 通过 / 0 失败` 出现在 verify 日志第 18310 行，证明**在链内跑过**而不是只单跑。

**剔除范围（给实质理由，不给工作量理由）**：

- **不给正式包/干净包加自动清理**。它们的语义就是"绝不覆盖客户数据"，那条纪律在那个语境下是对的；本轮修的是它被错误地套到了一次性演示包上。
- **不做"落款用内容哈希"**。要杜绝"size+mtime+版本全同而内容不同"需要每次启动哈希 200 MB，代价与收益不成比例；该局限已写进源码注释与本记录。
- **不做首次启动询问对话框**。负责人明确要求"自己检测、自己排除"，弹窗仍然是一个人工步骤。

#### 同轮出包与打包态实机冒烟

**产物**：`release\fieldtest-20260910-r65\工智策 1.1.5 现场功能测试包-未签名勿发布-20260910-自动清残留.exe`，349.7 MB，sha256 `7f3f0835a5cbdf5dc77507d8e1bf56198bdb9f46f2f16e297eb7360a989ebb15`，`NotSigned`。出包 exit `0`（落盘回读），构建日志 `⨯`/`error` 计数 `0`。

**上一轮 `release\fieldtest-20260910-r64\` 整目录已删除**——它仍带着本条缺陷，装它就会重现「演示账号不存在、现象伪装成密码错误」。同目录留着两个近乎同名的 350 MB 包，误装的代价远大于留存价值。`release\clean-20260910-r64\`（干净包，无语料）**保留未重出**：R65 对不带 `seed-db` 的包是 early return、代码路径一字未变，那份包的行为与重出的完全一致。

**包内逻辑复核**（asar 不压缩，直接在归档字节里查标记串——`asar.extractFile` 的路径形态在本版本上不可用，R64 那轮已踩过）：`planSeedDatabaseAction`、`sameCorpusOrigin(stampedOrigin, origin) && mainExists`、`['-wal', '-shm', '']`、`renameSync(item.to, item.from)`、`COGNIG_KEEP_EXISTING_DB`、`'superseded-'`、`.seed-db-origin.json`、`seedBundledDatabase()` **八条全部命中**，且反向断言旧入口名 `seedBundledDatabaseIfAbsent` **已不在包内**。

**冒烟夹具**（复现现场那台机器的形态，不是空目录）：有表但 `user_version=0` 的库（首启被打断的现代库）+ 孤儿 `-wal` + 旧归档库 + `db-snapshots\snapshot-1.db` + `ml\models\needle_coke\model.pkl` + 一个**非 `v65_*`** 的本地账号 `old_local_admin`——即"登录页能出来、但演示账号进不去"那个状态。

**第一次启动**（真实启动路径，**不能用 `GZT_SMOKE=1`**，那个开关会让植入整段早退）：

```
[SeedDB] 检测到与本包语料不一致的残留 5 项（chemical-decision.db-wal=旧库、chemical-decision.db=旧库、
         chemical-decision-archive.db=旧库、db-snapshots=指向旧库的快照池、ml\models=旧安装的 ML 模型），
         有库但无落款 → 自动清理后重新植入
[SeedDB] 已删除指向旧库的快照池：db-snapshots
[SeedDB] 已封存 4 项旧数据到 superseded-2026-09-10T09-30-24-563Z/：chemical-decision.db-wal、
         chemical-decision.db、chemical-decision-archive.db、ml_models
[SeedDB] 已植入随包主库：202.0 MB
[SeedDB] 随包演示语料植入完成
```

`[ERROR]` 行 **0**。残留列表里 `-wal` 排在 `.db` 之前（顺序不变量在打包态成立）。

**植入后活动库实查**：`user_version=95`、178 张表、账号恰为五个 `v65_*`、`old_local_admin` **已不在**（证明跑的是随包语料而不是旧库）、`v65_seed_admin` 口令 `argon2Verify` = `true`、分析任务 `2644` / 生产批次 `2190`、落款 `{"appVersion":"1.1.5","mainSize":211767296,"mainMtimeMs":1789012137787,"archiveSize":0}`。

**第二次启动（幂等性，必须验）**：仅一行 `[SeedDB] 目标机的库已是本包随包语料（落款一致），无需植入`，`[ERROR]` 行 0，封存目录仍恰为 **1** 份，启动前放进数据目录的探针文件 `probe-user-file.txt` 内容原样存活。**这条是必须的**：判据若不幂等，每次启动都会把上一轮的测试数据冲掉。

**四轴声明**：仓库实现/测试轴 ✅（本记录的门与反例）。运行时可达轴 ✅（上述打包态实机冒烟，含第二次启动幂等）。**现场验收轴仍为 `NO_FIELD_CONCLUSION`、发布批准轴仍为 No-Go**（未签名功能测试包，无 provenance / SBOM），本轮不外推。

---

### R64 · legacy 基线把「有表」当「老库」，被打断的现代库永久打砖（2026-09-10，Claude Opus 5 / 高推理强度）

**现场先报上来的，且第一次不用往返问现场。** 现场功能测试包连续启动失败，弹窗给的是 R61 那套可取证文本（失败阶段 `init_database` + 错误原文 + 日志与数据目录绝对路径），负责人把 `app.log` 原样发回——搬迁时刻、失败时刻、堆栈与 asar 路径全在里面，R61 那轮投入在本次事故里兑现。

**根因（本机复现，错误文本与现场逐字一致）**

坏库形态 = 「库里有表 + `user_version=0`」。`migrateOldTables` 用「`sqlite_master` 里表数 > 0」判定“这是 v1 之前的老库”→ 进严格模式 → 对 `process_metric_definitions` 执行 ALTER。而这张表是 Phase 5 clean-cut 时**基线自己 DROP 掉**的四层模板表，现代 schema 一张都不建（实测：随包种子库与活动库里 6 张老 schema 哨兵表全部不存在，`src/` 内无任何一处 CREATE）。缺表 → 非幂等错误 → 整包回滚 → 硬停，**且该库此后每次启动都同样失败、永不自愈**。

现场日志时间线：`06:41:21.404 [A1] 用户数据目录已搬迁：…chemical-process-decision-client → …工智策` → 13 秒后 `06:41:34.713` 第一次失败 → 此后每次启动同一条错误。

复现：`createCoreSchema` 建完表、不 stamp v1（崩溃／强杀／只拷走主库丢下 `-wal` 都会落在这个形态），下一次 `migrateOldTables` 抛出 `[DB Migration legacy] 非幂等错误：no such table: process_metric_definitions ← ALTER TABLE process_metric_definitions ADD COLUMN safe_range_min REAL`。

**修法：判据改为正向识别老 schema 哨兵表**

`isLegacySchemaDatabase()`（`migrations/legacy-baseline.ts` 唯一实现，`db-migrations.ts` 调用）按 6 张“老 schema 才有、现代 schema 明确不再建”的哨兵表判断。老库严格模式**一字未放宽**；非老库（全新库与被打断的现代库）缺表视为预期跳过，由第二遍 `finalizeMigrationBaseline` 在完整 schema 上补齐并 stamp v1，再逐包跑到 head，**自愈**。自愈路径打 WARN 留痕——否则“上次起不来、这次自己好了”在日志里无迹可循。参数名同步由 `isFreshDb` 改为 `tolerateMissingTables`（它表达的一直是“缺表是否算预期”，不是“库是不是新的”）。

**同轮修的两处同源缺陷**

- ②**WAL 三件套只搬走了主库**：`APPLICATION_DATA_ENTRY_NAMES` 只含 `chemical-decision.db`，不含 `-wal`/`-shm`，而本仓库的库全程 `journal_mode = WAL`——只搬主库会把尚未 checkpoint 的已提交事务留在原地，库照常打开、内容悄悄退回上一次 checkpoint，**没有任何报错**；旧目录也因此 `rmdir` 删不掉。改为按条目整体搬迁，`-wal`/`-shm` **先走、主库最后走**（“目标有主库却没有它的 WAL”是唯一会静默丢数据的中间态），冲突预检同步覆盖伴生文件（目标只剩一个孤儿 `-wal` 也算冲突）。
- ③**`target_in_use` 兼管了“旧目录只剩残留”**：搬完后旧目录常因非白名单残留（Cache 等）删不掉，于是**每次**启动都打“新旧用户数据目录各自都有主库”，而旧目录里根本没有库。已拆出 `legacy_residue` 并在 `index.ts` 单独按 INFO 打。这条不是文案洁癖——本次排查中它真的把判断引向过一个并不存在的第二个库。

**顺带查实：守这个场景的既有断言是恒真的**

`test/domains/migration-reliability.js` 的「legacy 基线非幂等错误必须抛出且不得 stamp v1」，夹具把 `property_correlations` 打成畸形表，但实测逼红它的一直是 `process_metric_definitions` 那条（在基线数组里排得更前）——**把破坏动作整行删掉，报错一字不变**。它从未走过自己声称要守的路径，反而一直踩在把现场打砖的那条路径上通过。已**就地升级**（不是刷掉）：夹具改造成带齐三张老表的真老库，并断言必须红在 `no such column: fluid`（夹具真正破坏的那张表）；另补三条 `R64-A①③④`。这是同类第四次，判据仍是 [[vacuous-assertions-on-unforced-paths]] 那条：“回退修复后这条还绿吗”。

**反例逐条实跑收据（全部真红）**

| 反例 | 注入 | 门 | 退出码 | 报错原文 |
|---|---|---|---:|---|
| ① | `runLegacyBaseline(database, tableCount === 0)`（退回表数判据） | `electron test/run-tests.js` | **1** | `R64-A④ …实际抛出：[DB Migration legacy] 非幂等错误：no such table: process_metric_definitions ← ALTER TABLE process_metric_definitions ADD COLUMN safe_range_min REAL`（= 现场原文） |
| ② | `sqliteEntryFileNames()` 退回 `[entry]`（只搬主库） | `test:v64-r6-move-safety` | **1** | `TC64-MOVE-SAFETY-6`：`ENOENT … to\chemical-decision.db-wal`；`-7`：目标已有伴生文件时必须按主库条目报冲突 |
| ③ | `reason` 恒为 `target_in_use` | `test:v64-a1-product-identity` | **1** | `场景二之二 …旧目录没有主库时不得报 target_in_use，实际 reason=target_in_use` |

三处源码在反例后均 `cmp -s` 确认**字节级还原**，重编译后 `dist/main/db-migrations.js` 回读无 `tableCount === 0` 残留。反例①下 `R64-A②③` 仍绿——这正是新夹具与旧夹具的区别：它们各自守各自的路径，不再互相顶包。

**实测门与退出码（单独落盘后回读）**

- 完整 `npm run verify` **落盘 `exit 0`**（日志 19237 行）。主回归 `通过 1171 / 失败 0 / 跳过 37`，共 `1208`；`TC64-MOVE-SAFETY 7/0`、`v64-a1-product-identity 22/0`、`R64-A①②③④` 四条均在链内产出收据。
- `npx tsc --noEmit` exit 0、`npm run build` exit 0。
- **跳过数比上一轮记录多 16 条，逐条核对全部是 `ml_server 离线` 引发的段级跳过**（SGX6/S81/S64/S121/P6/SMT1-4/predict），与本改动无关；总数 `1208` 与上一轮 `1210` 的差额同源（一个段级 skip 只计 1 条，而 ML 起着时该段内是多条）。本轮后台通知报的码与落盘码一致，仍以落盘为准。

**剔除范围（给实质理由，不是工作量）**

DB-Guard 在每次失败启动前都会对坏库做一次 `VACUUM INTO` 滚动快照（`quick_check` 认为它是健康的，它只是没盖版本章），池只有 5 份——现场 8 次失败已把事故前的健康快照全部轮掉。**本轮不改**：把快照点挪到“启动成功之后”，是在重新定义“最后一次已知良好”指的是哪个时刻，牵连 `pre-upgrade-` 池的分工与主库连接开着时再开一个连接做 VACUUM 的锁行为，属另一个命题；而**触发它的那条可达路径（v0 半成品库反复失败）已被本条 A 关掉**。另按负责人 2026-09-10 明确：现场机是测试环境、随时可卸载重装，本轮不做任何数据抢救侧的工作。

**同轮出包（2026-09-10 16:38–16:45）**

旧的两个包**都带这个缺陷**（`release/1.1.5-dc6da288b984` 正式包出自 commit `dc6da288b984`、`release/fieldtest-20260910` 现场功能测试包出自当日 13:27），已按负责人要求删除，两份合计 3.0 GB。新出两个，均含本条三处修复（逐个从 `app.asar` 里抽出 `dist/main/*.js` 复验：`isLegacySchemaDatabase` 在、`tableCount === 0` 残留 0、WAL 伴生后缀在、`legacy_residue` 在）：

| 包 | 文件 | 大小 | SHA-256 |
|---|---|---:|---|
| 现场功能测试包（带语料） | `release/fieldtest-20260910-r64/工智策 1.1.5 现场功能测试包-未签名勿发布-20260910-修复启动失败.exe` | 349.7 MB | `bf5a7d72adeaa158ad0e6b27c4d142ceb201e2ffbeaeb5f3856bdaeb8b6bf7e1` |
| 干净包（无演示语料） | `release/clean-20260910-r64/工智策 1.1.5 干净包-无演示语料-未签名勿发布-20260910-修复启动失败.exe` | 336.4 MB | `4b79e4252010fe465ccb1ddb9abafb35dc77f6fb8771943b0f7f7cdd34dfc320` |

两个包都走 `scripts/electron-builder-fieldtest.cjs`（`COGNIG_FIELD_TEST_BUILD=1`），staging 由 `prepare-fieldtest-ml-staging.js` 重新生成（`needle_coke=45` 复验通过，合成工艺目录已由 R63 的判据剔除，仅剩 `alkylation` 无模型资产的既有告警）；干净包只是不传 `COGNIG_FIELD_TEST_SEED_DB`，其余输入逐字相同。随包语料复用当日 12:48 生成的那份（`user_version=95`、178 表，与本条修复无关，重生成不会有任何差异）。

**打包态实机冒烟（两条都真跑，不是源码断言）**

- **把现场那个坏库形态喂给新包**：临时 userData 里放一个 40 表 / `user_version=0` / 无 `process_metric_definitions` 的库（= 现场形态），用 `win-unpacked\CogniG.exe --user-data-dir=<该目录>` 启动 → **不再弹失败框**，日志第 3 行即本条新增的自愈 WARN（`库已有 40 张表但 user_version=0…判定为首次建库被中断的现代库`），随后 v2→v95 逐包应用，收尾 `user_version=95 / 178 表`，全程 `[ERROR]` 行数 **0**。同一个输入在旧包上必然弹框硬停。
- **全新目录装现场包**：`已植入随包主库：202.0 MB` → `随包演示语料植入完成（仅首次安装执行）` → 库直接是 `user_version=95 / 178 表`（无迁移可跑）→ ML 侧车从包内 `resources/cognig-ml-release/ml_server/ml_server.exe` 起来。

**尚未做到的（不得当成已发布）**：这两个都是**未签名、无 provenance、未过 `verify:release`** 的测试级产物。真正的正式发布包要走 `npm run verify:release`，它硬性要求 `assertCleanRepository()`（完全 clean 的 commit——本轮改动尚未提交，提交由负责人执行）与受控离线 wheelhouse（`COGNIG_PYTHON_EXE` / `COGNIG_ML_WHEELHOUSE`，当前 shell 未设）。**发布轴仍为 No-Go。**

**四轴声明**

全部落在**第一轴**（仓库实现/测试）。**运行时可达轴未声明**——自愈路径没有在真实 Electron 启动里走过一次，夹具走的是 `createAllTables` 的迁移核心三步（不含种子与运行模式档案）。现场验收继续 `NO_FIELD_CONCLUSION`（现场要装上新包才谈得上验证）；发布批准继续 No-Go。未执行 Git commit/push。

### R63 · 测试残留的合成工艺目录被打进现场包（2026-09-10，Claude Opus 5 / 高推理强度）

**是负责人在出包过程中叫停的。** 我在 staging 日志里看到「以下工艺目录里没有模型资产，随包但不可预测」列了 200 多个名字，判断成"仓库里的既有脏数据、不影响功能"就继续出包了——**这个判断是错的**，叫停后逐项查证才看清严重程度。

**实测底账**（2026-09-10，`ml/models`）：

| 分类 | 个数 | 内容 |
|---|---|---|
| 真实工艺 | 2 | `needle_coke`（46 文件，含 45 个模型资产）、`alkylation`（仅 `data_pool.json`，无模型） |
| 合成工艺目录 | 252 | 名字形如 `<用例码>_<13 位毫秒时间戳>`，git 从未跟踪 |
| ↳ 其中**带真实模型资产** | 2 | `p6iso_a_1788851552796`(10 文件)、`p6iso_b_1788851552796`(13 文件) |

产生链条：在线 ML 的门为了不改写仓库里已提交的真实工艺，用时间戳后缀建一次性工艺（`test/domains/ml-namespace-capability.js:19` 等）；收尾调的是 `clearMLData()`，**它清样本与模型、不删目录**，于是目录连同 `version_snapshots/1.json` 留了下来。`.gitignore:97` 的 `ml/models/*_[0-9]{13}/` 说明这类残留早被认定为测试产物——**但那只挡住了版本控制，没挡住打包**。`prepare-fieldtest-ml-staging.js` 整目录 `cpSync` 仓库 `ml/models`，把它们全带进包，并给两个带资产的目录生成了信任清单。后果不是"目录脏"，是**包内容不实**：现场看到的是「随包支持 p6iso_a / p6iso_b 这两个工艺」。

**交付（三层，缺任何一层都不成立）**

1. **判据只写一处**：新增 `scripts/synthetic-model-dirs.js`，导出正则与 `listSyntheticProcessDirs` / `purgeSyntheticProcessDirs`。与 `.gitignore` 是同一条约定，打包侧与测试侧都从这里取——两边各写一份正则迟早对不上。
2. **打包侧 fail-closed**：`prepare-fieldtest-ml-staging.js` 在 **staging 副本**上剔除（不动仓库），剔完就地复验，**留一个即硬失败**。剔除数量如实打印。
3. **不再产生**：`test/run-tests.js` 收尾清理并复验，没清干净就计入失败项。实测每跑一轮门新增约 10 个，第三轮 `verify` 收尾一次清掉 21 个——不接这一层，清了还会再堆。

**现存残留处置**：252 个目录移到 `E:\CogniG-quarantine-20260910-ml-models\`（仓库外，删除权留给负责人）。`git status` 对 `ml/models` 无变更——它们从来就不在版本控制里。

**反例逐条实跑收据**

| # | 注入的回退 | 实测 | 红在哪一条 |
|---|---|---|---|
| A | staging 不剔除（`purged = []`） | exit **1** | 「测试残留工艺目录仍在 staging 里：p6iso_a_1788851552796」 |
| B | `purgeSyntheticProcessDirs` 改成 no-op | `run-tests` exit **1**（1189/**1**/21） | 「ml/models 仍残留 11 个合成工艺目录」 |

**A 的第一版夹具是无效的，必须记下来**：最初用手造的 `probe_r63_1234567890123/model.pkl` 当夹具，确实 exit 1，但红在**清单生成器的白名单**（`model.pkl` 不是合法工件名）——根本没打到被测的那条路径。换成隔离区里**真的**那个 `p6iso_a_1788851552796` 重做，才红在预期断言上。同型教训见 [[counterfactual-fixtures-and-fake-flakes]]。

正例侧：staging 打印「已剔除 1 个测试残留工艺目录（未进包）」，`needle_coke=45` 清单复验通过，staging 内只剩 `alkylation` + `needle_coke`。

**保留 `alkylation` 的理由**：它没有模型资产（只有 `data_pool.json`），但是**真实工艺、git 已跟踪**，判据是"合成目录名"而不是"有没有模型"，所以不剔除；staging 仍会如实打印它「随包但不可预测」，避免被读成"alkylation 模型已随包"。

**四轴声明**：仅落第一轴。第三轮完整 `verify` exit 0（1189/0/21）。

### R62 · 安装向导默认目录暴露开发内部包名（2026-09-10，Claude Opus 5 / 高推理强度）

**根因不是猜的，是读上游实现读出来的**：`node_modules/app-builder-lib/out/targets/targetUtil.js:40-42`

```js
function getWindowsInstallationDirName(appInfo, isTryToUseProductName) {
  return isTryToUseProductName && /^[-_+0-9a-zA-Z .]+$/.test(appInfo.productFilename)
    ? appInfo.productFilename : appInfo.sanitizedName;
}
```

`productFilename` 为「工智策」，不匹配那条纯 ASCII 白名单，于是回退到 `appInfo.sanitizedName` —— 也就是 `package.json` 的 `name`（`chemical-process-decision-client`）。`oneClick:false` 使 `isTryToUseProductName` 恒为 true，所以**每一个版本的包都会这样**，先前"那台机装的是老包"的推断已被这条事实推翻（用户截图的正是 1.1.5 当前包）。

**裁定与交付**：负责人 2026-09-10 选 ASCII 可执行名。`build.win.executableName='CogniG'` 一处配置即可——`appInfo.productFilename` 取值顺序是 `executableName ?? sanitizedProductName`，改后匹配白名单，安装目录与主程序都成为 `CogniG`。**不受影响的四项**：安装包文件名（走 `artifactName` 默认的 `${productName}`）、快捷方式名（`nsis.shortcutName='工智策'`）、窗口标题与 AUMID、以及 **userData 目录**（跟 `app.getName()`＝`productName` 走）。选它而不选中文目录，是因为中文目录要额外挂一段自定义 NSIS 脚本改写 `$INSTDIR`，且会让 ML 侧车 exe 路径整条含中文，GBK 环境下的编码风险要另行验证（R57 已经吃过一次）。

**门**（接进既有 `test:v64-a1-product-identity`，不新建）：①调用 electron-builder **本人的** `getWindowsInstallationDirName` + `sanitizeFileName` 判目录名，断言它不等于 `package.json` 的 `name`——不重写一遍白名单正则，重写的那份只会跟自己的理解对话；②守住上一条复刻的上游取值顺序（`appInfo.js` 里 `productFilename = executableName != null ? …`），upstream 改语义时这道门要红，而不是让①继续用一个已不成立的前提算出"通过"；③`src/main/*.ts` 不得出现可执行名字面量 + `LEGACY_USER_DATA_DIR_NAME` 仍等于 `pkg.name`，防"为了安装目录好看顺手把数据目录也搬家"。

**反例逐条实跑收据**

| # | 注入的回退 | 实测 | 红在哪一条 |
|---|---|---|---|
| F | 删掉 `build.win.executableName` | exit **1**（19/20） | 安装默认目录不得回退到内部包名 |
| G | 在 `src/main/ml-paths.ts` 写入可执行名字面量 | exit **1**（19/20） | 改可执行名不得动到数据目录名 |
| H | 改 `node_modules/.../appInfo.js` 的 `productFilename` 取值顺序 | exit **1**（19/20） | 上游「executableName 优先」语义仍然成立 |

三条均已还原（`diff -q` 一致，含被改动的 `node_modules` 文件）并复跑 `test:v64-a1-product-identity` exit **0**、20/20。

**端到端证据与其边界**：另打了一个**只含 `dist/main/index.js` 的最小 NSIS 探针包**（配置在 scratchpad，不进仓库）验证，产物 `win-unpacked/CogniG.exe` —— 主程序名与安装目录名同取自 `appInfo.productFilename`，前者实测为 `CogniG` 即证明该字段已生效。**未做的一步要说清**：没有运行安装器 UI 去肉眼确认目录输入框，NSIS 把 `INSTDIR` 编译进压缩数据段，`strings` 与 `builder-debug.yml` 都取不到；下一次真实出包安装时即可当场看到。

**顺带修正一条早先的错误推断**：现场机安装目录是英文名，我先前据此推断"那台机装的是 A1 改名之前的老包"。这是错的——中文产品名在任何版本都会回退到英文包名。该推断没有进入任何交付物，仅在对话中出现。

**四轴声明**：仅落第一轴。发布轴仍 No-Go（探针包未签名、未走 `verify:release`）。

### R61 · 启动期致命失败在现场不可自助取证（2026-09-10，Claude Opus 5 / 高推理强度）

**起因是一次真实现场故障，不是代码审查的推测。** 现场机全新安装现场功能测试包后弹「数据库初始化或迁移失败」，本机复现三条路径全部**启动成功**：源码树 `electron .`（真实活动库，迁移 v93→v95 正常）、新包 `release/1.1.5-dc6da288b984` + 空数据目录、现场包 `release/fieldtest-20260908` + 空数据目录（v1→v95 全应用、ML 模型植入、ML 起来）。差异只能在那台机的环境里——而**现场拿不出证据**：弹窗一句结论，实施人员按产品名去 `%APPDATA%\工智策` 找日志，那台机装的却是英文包名目录，记事本只回一句「系统找不到指定的路径」。最终靠 `--user-data-dir` 换空目录启动一次才定位到「问题在原数据目录、不在包」。**本条修的就是这段取证链，不是那台机的具体故障**（现场数据无价值，未取证即处置）。

**交付范围**

- 新增 `src/main/startup-failure.ts`：`describeStartupFailure()` 纯函数（不碰 electron，门可直接断言）+ `reportStartupFailure()` 弹窗出口。正文固定含五项：失败阶段（人话＋枚举）、错误原文（**不裁剪**，被裁掉的往往正是 `SQLITE_*` 原因码）、数据目录、库文件、日志文件三个绝对路径，以及一条可执行的自助判据（换 `--user-data-dir` 启一次；原目录一字不动）。`app.isReady()` 之前退化为 `showErrorBox`（A2/A1 那段没有带按钮的对话框），之后给「打开日志所在目录／复制详情／退出」——现场机没有开发环境，让人手打中文路径正是这次踩的坑。
- `src/main/bootstrap.ts`：`bootstrapApp()` 内按九个阶段推进 `stage`，失败时落 `_lastBootstrapFailure` 并把 `stage=` 写进日志；新增 `getLastBootstrapFailure()`。此前只有一句 `Database initialization failed`，无从判断是植入语料、迁移还是种子写入炸的。
- `src/main/index.ts`：两个致命出口（A2/A1 数据目录、bootstrap 失败）统一走 `reportStartupFailure()`，路径由 `currentStartupPaths()` **每次现取不缓存**——A2 重定向与 A1 搬迁都会在启动早期改写 userData，缓存值会把现场引到一个根本没在用的目录去找证据。
- `src/main/logger.ts`：导出 `getLogFilePath()`。
- `test/v64-a1-product-identity.js`：**不新建门**（照 R60 成例），四项断言接进既有门——正文五要素、`bootstrap.ts` 里出现的每个阶段都必须有人话标签（正则扫源码 × 运行时 `STAGE_LABEL`，新增阶段漏标签即红）、两个致命出口不得再直接调 `showErrorBox`、日志路径可被外部取到且是绝对路径。

**反例逐条实跑收据**（每条注入后单跑、退出码单独落盘回读）

| # | 注入的回退 | 实测 | 红在哪一条 |
|---|---|---|---|
| A | 从正文里删掉「日志文件」那一行 | exit **1**（16/17） | 必须显示日志文件绝对路径 |
| B | `bootstrap.ts` 加一个没登记标签的阶段 `unlabeled_step` | exit **1**（16/17） | 阶段 unlabeled_step 缺人话标签 |
| C | 数据库失败出口退回裸 `dialog.showErrorBox('工智策启动失败', '…应用未启动。')` | exit **1**（16/17） | index.ts 不得直接调 showErrorBox |
| D | 撤销 `logger.getLogFilePath` 的 `export` | 编译即 exit **2**，门 exit **1**（16/17） | logger 必须暴露日志绝对路径 |
| E | 删掉自助判据那两行 | exit **1**（16/17） | 必须给出下一步可执行的自助判据 |

每条回退后均已还原并复跑：`test:v64-a1-product-identity` exit **0**、17/17，`startup-failure.ts` 经 `diff -q` 字节级还原。

**剔除范围**

- **不做「失败时自动隔离旧数据目录并重建」**：那是在无归因的情况下动用户的库，与 A1-F 那条「宁可开不起来也不能静默换一份空库」的既有纪律直接冲突。弹窗给判据，处置权留给人。
- **不改现场那台机的故障根因**：未取证（负责人明示该机数据无价值、直接处理），因此本条不写任何关于「旧库残留导致迁移失败」的结论——那仍是推测。

**四轴声明**：仅落第一轴（仓库实现/测试）。运行时可达未单独取证（弹窗路径需真实失败态才能点开），现场验收与发布批准原样继承 `NO_FIELD_CONCLUSION` / No-Go。

### R39 · G1 在线基线孤儿门归因与重标定（2026-09-08，Claude Opus 5 / 高推理强度）

**先归因、后重标定。** 下面每一处差异都单独定性到类别并给出证据；`V62_G1_UPDATE_GOLDEN=1` 只在归因完成之后跑了一次。目标是**在线**门 `test:v62-g1-characterization-online`，与离线门 `test:v62-g1-characterization`（G2 收口时刷过 `offline-baseline.golden.json`，+8 行纯新增补新键）**不是同一份 golden、互不影响**，本条一个字节都没动离线夹具。

文件所有权：`test/v62-g1-characterization-online.js`、`test/fixtures/v62-g1/online-baseline.golden.json`、`package.json` 的 `test:v65-heavy` 一行。

#### 一、先修比对方法：假差异淹掉真差异

冻结前的第一次实跑报 **159 处偏移**，其中绝大多数是假的。根因在 `compareContract` 把数组当普通对象递归，**下标即键**；而本文件冻结的数组全是 `sortedKeys()` 产出的**有序键集合**，往里插一个新键会把它后面每一项都挪一格。4 个新键于是被放大成几十条"实际=A 期望=B"的错位行，真正的语义翻转（OOD 判定、拒答分支）混在里面根本看不出来。

改成**按值匹配**（新增 / 缺失 / 纯顺序变化三类）后，同一份运行时状态报 **38 处**——`159 → 38`，差的 121 条全部是错位噪声。归因是在这 38 条上做的。

#### 二、逐类归因（四类，逐条给结论）

**① 缺键 —— 全部是能力新增，没有任何一个键被删。** 判据不是"看着像新增"，而是 `git log -S` 定位到引入提交：

| 位置 | 新增键 | 引入 | 结论 |
|---|---|---|---|
| `train_status.response_keys` | `artifact_integrity`、`artifact_recovery` | `1cbc89c`（2026-08-18，R33 冷启动自愈/完整性收据） | 能力新增 |
| 三个 predict 分支的 `response_keys` | `uncertainty`、`uncertainty_decision`、`abstain_reasons`、`supplement_evidence`、`abstained`、`applicability_domain` | `3eca837`（2026-08-02「6.2完工」，H5 拒答四档 + L1 应用域） | 能力新增 |
| 三个分支的 `applicability_domain_keys` | `simca`、`leverage`、`knn`、`level`、`reason_codes`、`formal_recommendation_allowed` | 同上 | 从 `null` 变成有值 |

golden v1 冻结于 `d6048da`（2026-08-01），H5 那批键是**第二天**落的——这条红从第一天起就存在，只是没有任何链看得见它。**`缺失` 侧只有一处**：`predict_far_ood` / `predict_missing_features` 的 `prediction_keys` 少了 14 个键，而那正是下面 ③ 的拒答后果，不是键被删。

**② 数值漂移 —— 已收敛，且是用「平移输入时间戳」而不是短间隔连跑证明的。**

短间隔连跑会被量化步长藏住时钟依赖，所以做了决定性探针：把夹具全部样本的 `_recorded_at` 由 `2026-08-01` 平移到 `2026-03-01`（−5 个月）后重跑，**全快照（contract + metrics + `raw_first_solution` + `raw_in_domain_prediction`）差异字段数 = 0**，门仍 exit `0`。平移全体时间戳与拨动墙上时钟数学等价（R47 的 S2/S5 同一判据）；在 R47 修复前，5 个月相当于把权重挪过**几千个**量化格，不可能逐位相同。**R47 的前置阻断确已解除。** 探针后源码 `cmp` 字节级还原。

另有三次独立进程重跑（`snap2` 17:23:24 / `snap3` 17:25:59 / `snap4` 17:33:16，跨约 10 分钟），同样口径两两差异字段数 = 0。**这三轮只是佐证，不是判据**——短间隔连跑会被量化步长藏住时钟依赖，决定性的是上面那个平移探针。

在这个前提下，与 v1 相比真正变了的数值只有三处，且都能指到具体来源：

- `predict_in_domain.confidence_score` `0.5793 → 0.8993`、`trust_score` `0.5289 → 0.7909`：H5 的 `apply_trust_policy` 按判定档封顶（`PREDICT` 档 cap 1.0）。v1 时域内点被误判 `out_of_dist` 才压到 0.53——**是 ③ 的 OOD 修复带上来的，不是可信度被无故调高**。
- `predict_far_ood` / `predict_missing_features` 的 `confidence_score`、`trust_score` 双双 `→ 0.15`：`ABSTAIN` 档的 cap 就是 0.15。
- `reverse_infer.risk_score` `0.0002 → 0.051`：`reverse.py:464` 的公式自 2026-07-02 一字未改，变的是被它度量的**最优点位置**（`avg_rel_dev` 对特征中位数的相对偏移）。上游是 R51/R54/R55 改掉的模型本身。它现在稳定（三轮 + 平移探针逐位相同），**不是 flaky**。

`metrics.train`（CV-MAE/R²）与区间宽度全部落在 5% 相对容差内，未构成偏移。

**③ OOD 结果变化 —— 缺陷被修好了，这一类该刷，而且必须顺带改断言。**

v1 冻结的是 **W-9「OOD 完全不可分辨」**：训练分布正中心的点与三特征同时远离训练域（温度 400 vs 100–140、压力 1200 vs 250–350、进料 5 vs 90–110）的点**同判 `out_of_dist`**。现在：域内 `in_dist`、极端域外 `out_of_dist`，`applicability_domain.level` 分别是 `IN_DOMAIN` / `OUT_OF_DOMAIN`。**OOD 从此可分辨。**

**④ 远离/缺失输入分支的语义变化 —— 同样是缺陷被修好了。**

- 原 **W-10「极端外推不降级」**（误差 ~59% 却照常出点值、trust 与域内几乎相同）：现在 `uncertainty_decision=ABSTAIN`、`abstain_reasons=['OUT_OF_DOMAIN']`、`prediction_count=0`、trust 封顶 0.15、`formal_recommendation_allowed=false`。
- 原 **W-11「缺特征静默中位数填充」**（trust 差异 < 0.01，界面看不出证据不足）：现在 `ABSTAIN` + `abstain_reasons=['KEY_FEATURES_MISSING']`、`prediction_count=0`。注意它的 `ood_status` 仍是 `in_dist`——中位数填充后的点确实落在域内，**拦住它的是特征完备性而不是 OOD**，两条证据各司其职，没有互相顶替。
- **W-12 仍然成立，原样保留不动**：`reverse_infer` 响应键仍叫 `pareto_solutions`、`has_nondominated_marker` 仍是 `false`、仍是保守/均衡/激进三组权重。"Pareto 前沿"至今无实现支撑，纠正任务仍是 O3。本轮 `contract.reverse_infer` 零偏移，即这条缺陷**没有被悄悄改动过**。

#### 三、"缺陷被修好"不等于"刷掉就完事"

W-9/W-10/W-11 三条具名断言冻结的是**缺陷**。缺陷修好后它们必然转红，但**删掉或整体刷新等于把新能力交给没人看守**——H5 若哪天退回去，没有任何一条会响。三条就地升级为守住修复后行为的 B-5 / B-6 / B-7，原文以注释保留说明"这里曾经是什么样"。

同理，快照整形层补进了 `uncertainty_decision`、`abstained`、`abstain_reasons`、`supplement_evidence_count`、`applicability_domain_level` / `reason_codes` / `formal_recommendation_allowed`。**不补这些，重标定只会把「predictions 变成空数组」冻结成一堆 `null`，拒答的理由与证据反而一处都守不住**——那才是这次真正该冻的东西。

另加 **B-8**：域内路径必须仍然出预测且不拒答。没有它，"把所有输入一律拒答"能让 B-5/B-6/B-7 全绿。

`fixture_version` 由 `v62.g1.online.v1` 升到 `v2`（不等即直接判红，不给顺手混过去的余地）。

#### 四、反例逐条实跑（两组，各自单独落盘退出码后回读）

**反例 A —— 摘掉拒答隐藏**（`predict.py:180` 的 `visible_predictions = predictions if decision in {'PREDICT','DEGRADED'} else []` 改为无条件放行）：门 exit **`1`**，golden 报 **22 处**偏移，逐条落在 `predict_far_ood` / `predict_missing_features` 的 `prediction_count 1≠0`、区间键回来、`predicted_value` 由 `null` 变回 `81.2979` / `82.7468`。

**反例 B —— 同一处改动，但用 `V62_G1_UPDATE_GOLDEN=1` 绕过 golden 比对**：门 exit **`1`**，红在具名断言本身——`AssertionError: B-6 拒答时不得再放出可见预测 / 1 !== 0`。

**为什么非要做 B**：反例 A 里 golden 比对先抛，B-6/B-7 **根本没执行到**，只凭 A 就说"具名断言有鉴别力"是恒真断言。B 把 golden 那一关摘掉，才证明这些断言自己能咬住。两组反例后 `ml/engines/predict.py` 与 golden 均已 `cmp` 字节级还原。

#### 五、裁定：接进链，挂 `test:v65-heavy` → `verify:nightly`

**不保持孤儿。** 修完继续放着等于下一轮还是没人看见。

- **挂哪条**：`test:v65-heavy`，与 R45 / R46 / R47 同一惯例——那条链正是"需要 `ml/.venv` 的 ML 门"的集合，且经 `verify:nightly` 收口。已回读 `package.json` 确认 `test:v65-heavy` 现引用本门、`verify:nightly` 引用 `test:v65-heavy`。
- **为什么不进常规 `verify`**：本门要起真 Python 侧车并真训一个 XGBoost 模型，单跑约 2.5 分钟且硬依赖 `ml/.venv`；常规 `verify` 必须在没有 venv 的机器上可跑完。
- **为什么不用 `test/helpers/v65-ml-contract-stub.js`**（R52② 的做法）：已回读该桩——它只有 `/health`、`/train_status`、`/train` 三条路由，**没有 `/predict`，也没有 `/reverse_infer`**，其余一律 404。它替代的是"应用侧要连一个 ML 服务"这件事；而本门自己就是 ML 客户端，冻结的正是真模型的预测、区间、OOD 与反算。套上桩等于把门测成空壳。本门沿用 Q1 隔离纪律自建随机端口与临时 `ML_MODEL_DIR`，不触碰既有 17765 服务，无论成败都回收子进程与临时目录。

#### 六、实测门与退出码（全部单独落盘后回读，**不认后台通知报的码**——本轮七次后台通知**一律报 `0`**，落盘实际是 `1 / 1 / 0 / 0 / 1 / 1 / 0`，**四次对不上**）

| 命令 | 落盘退出码 | 说明 |
|---|---|---|
| `node test/v62-g1-characterization-online.js`（改比对方法前） | **1** | 159 处偏移，绝大多数是下标错位噪声 |
| 同上（改比对方法后、重标定前） | **1** | 38 处偏移，即上文归因的那一批 |
| 同上（`V62_G1_UPDATE_GOLDEN=1` 重标定） | **0** | 写入 golden v2，具名断言同轮全过 |
| 同上（时间戳平移 −5 个月探针） | **0** | 全快照差异字段数 **0** |
| 同上（反例 A：摘掉拒答隐藏） | **1** | golden 22 处偏移 |
| 同上（反例 B：同改动 + 绕过 golden） | **1** | 红在 `B-6 拒答时不得再放出可见预测` |
| 同上（收口复跑，第三个独立进程轮） | **0** | 与重标定轮快照逐位相同 |

#### 七、剔除范围

- **未改任何 ML 源码**：`ml/engines/` 下两次改动都是反例探针，跑完即字节级还原（`cmp` 已核）。本条只改测试与夹具。
- **未动离线门**：`test:v62-g1-characterization` 与 `offline-baseline.golden.json` 零改动。
- **W-12 不修**：非支配标记缺失是 O3 的命题，本条只负责证明它没被悄悄改动。
- **`docs/CURRENT_BASELINE.md` 第 231 行的"不进 `verify` 链"保持原样**：那是 2026-08-01 轮次的历史证据摘录，且本门接的是 `verify:nightly` 不是 `verify`，该表述仍然成立。
- **未跑完整 `npm run verify`**：本条改动只落在一个孤儿门的测试文件、它自己的夹具、以及 `test:v65-heavy` 追加的一行，未触及数据库、鉴权、渲染层或跨模块契约（分级验证 C 级）。**因此不宣称主链通过。**

#### 八、四轴声明

- 仓库实现/测试：✅（门 exit 0，两组反例各自 exit 1 且红在预期位置，时间戳平移探针 0 差异）。
- 运行时可达：本条未涉及 Electron 编排与页面旅程，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

---

### R53 · 评分与区间口径按时间窗分层报告（2026-09-08，Claude Opus 5 / 高推理强度）

按负责人 2026-09-08 的方向 D 裁定实施，选型与两条否决理由不重新论证。文件所有权：
`ml/engines/conformal.py`、`ml/engines/training.py`、`src/renderer/pages/page-ml-monitor.js`、
`src/renderer/locales/en.js`、`test/v66-r53-windowed-metrics.py`、`test/v66-r53-ui-windowed.js`、`package.json`。

#### 一、交付形状：**复用**已有 Mondrian 机制，不新建校准框架

- 新增 `conformal.build_time_window_coverage_report()`：同一份校准集、同一个
  `build_mondrian_calibration`，只换一条**时间窗**分组轴。组内边际就是本窗 conformity scores
  过既有 `finite_sample_quantile`，**⌈(n+1)(1-α)⌉ 一个字没动**；组样本不足时沿用既有
  `min_group_n` 与 `select_margin` 的回退全局逻辑，来源如实写成 `global_fallback_group_unavailable`。
- 时间轴来自新增的 `_sample_age_days` 列（相对**池内最新样本**的天数）。基准与 R47 的时间衰减
  **共用同一个函数**，全程不读墙上时钟——否则等于在 R47 刚堵上的确定性缺口上重新开一个。
  与衰减有一处**故意不同**：衰减把时间未知的样本当"最新"（不惩罚，向后兼容），分窗报告
  **不能**这么干，未知即归入显式的 `AGE_UNKNOWN` 窗，不并进"最近三个月"。
- 分层评分 `metrics[target].windowed_metrics`：同一批折外预测，按最近 3/6/12 个月与全量各算一次
  MAE/R²，仍然不加权。
- `metric_weighted=false` **一个字没改**，但补了 `metric_weighted_meaning` / `recent_view` /
  `weighted_conformal_rejected` 三段人话，并在界面上落地（见第四节）。

#### 二、🔴 覆盖率保证不退化：三条约束与它们的实测证据

| 约束 | 落地 | 反例锚点 |
|---|---|---|
| **窗口必须互斥** | Mondrian 要求分组是校准集的一个**划分**。窗口一旦嵌套（"最近 3 个月" ⊂ "最近 6 个月"），同一个校准点被多组重复使用，组内有限样本论证当场失效。故 conformal 侧用互斥桶 `0-3M / 3-6M / 6-12M / 12M+`；**嵌套的累计窗只用于描述性评分**（不承载覆盖保证，字段里写死 `guarantee: DESCRIPTIVE_ONLY`） | S1（反例 A） |
| **分位点必须带有限样本修正** | 组内仍走 `finite_sample_quantile`；门用同一函数在本窗数据上**独立重算**比对，并顺带断言它与经验分位数在本夹具上**确实不同**（否则这条对反例 B 没有鉴别力） | S2（反例 B/D） |
| **样本不足的窗不得发保证** | `status='unavailable'` + `margin=None` + 来源标 `global_fallback_group_unavailable` | S3/S4（反例 C） |

⚠ **一处自查纠错，值得留档**：S1 最初写成"各窗样本数之和 == 报告里的 `global_n`"。反例 A
（真嵌套：同一个点复制进多个组）实跑时 **S1 竟然是绿的**——因为两个数都来自同一份被污染的分组结果，
点被复制时它们**一起变大**。这正是 [[vacuous-assertions-on-unforced-paths]]：断言名字写着互斥，
实际拿分组结果自己证自己。改为以**未经分组的入参行数** `input_calibration_n` 作独立基准后，
反例 A 立刻转红。判别方法很便宜：**回退后这条还绿吗**——绿就说明它没在守它声称的东西。

#### 三、实测：近期与历史的区间宽度差了一个数量级

160→216 条、跨 18 个月、200 天前有一次台阶漂移（特征里没有这个变量）的语料：

| 时间窗 | 校准 n | 本窗边际 | 实测覆盖 | 来源 |
|---|---:|---:|---:|---|
| 最近 3 个月 | 10 | **1.2452** | 86.7% | 本窗独立校准 |
| 3–6 个月前 | 17 | 2.9089 | 100% | 本窗独立校准 |
| 6–12 个月前 | 16 | 21.2517 | 92.6% | 本窗独立校准 |
| 12 个月以前 | 1 | — | 80% | **回退全局**（样本不足，不声明本窗保证） |
| 全局（历史混合） | 44 | **16.1372** | — | — |

分层评分（同一批折外预测）：MAE 最近 3 个月 **4.2465** / 最近 6 个月 4.4308 / 最近 12 个月 8.8668 /
全量 9.1371。

**这张表就是本条要解决的问题本身**：对外说"区间覆盖 90%"时用的是全局边际 **16.14**，而最近三个月的
实际需要只有 **1.25**——历史混合分布上的那个数字，对最近这批制程既不准确也不有用。现在两个视图
并排放着，且都是标准 split conformal。

#### 四、界面：`metric_weighted=false` 写成人话（UX 五公约）

- **人语**：窗口代号 `W0_3M`/`RECENT_3M` 一个都不上界面，说成"最近 3 个月"；门里对**渲染后的 HTML**
  逐个代号断言不出现。
- **禁裸 JSON**：报告对象不得 stringify 上界面；门断言 `margin_source`、`REPORT_ONLY`、`{"` 等机器字面量
  一个不出现。
- **不许编**：样本不足的窗必须显示"样本不足 + 用的是全局边际"，**不得**显示成一个覆盖率数字。
- 覆盖率卡与指标表各加一句人话：不按新旧加权、这是历史全部样本混在一起的数、想看近期读下面的分层。
- 两个渲染函数在门里**真执行**（`vm` 跑源码 + 真实 `_mlCalibrationPct`），不是正则看一眼；16 条中文
  文案当场同步 `en.js`。

#### 五、反例逐条实跑（十组，每组单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 🔴 conformal 分窗改用**嵌套**窗口（同一校准点进多个组） | **1** | S1 / S2 / S5 |
| B | 组边际改用**经验分位数**（丢掉 (n+1) 有限样本修正） | **1** | S2 |
| C | 忽略 `min_group_n`，样本不足的窗照样发边际 | **1** | S0 / S3 / S4 |
| D | 组边际改用**全局** scores（冒充本窗保证） | **1** | S2 |
| E | 时间窗标签挤进部署用的分组轴（报告参与区间生成） | **1** | S5 |
| F | 分层评分不按窗过滤（用全量冒充近期） | **1** | S7 |
| G | 删掉 `metric_weighted` 的人话说明 | **1** | S8 |
| H | 界面直接渲染窗口代号 | **1** | UI-1 |
| I | 把报告对象裸 JSON 甩上界面 | **1** | UI-1 / UI-2 |
| J | 样本不足的窗也显示一个覆盖率数字 | **1** | UI-3 |

S0 是防恒真护栏：先证明语料真的跨多窗，**且同时**造出"够样本"与"不够样本"两种窗——只走通一种分支时，
S3/S4 的通过说明不了什么。S7 靠那次台阶漂移把"分层评分真的在按新旧切行"逼出来（近窗 MAE 必须显著低于全量）。

#### 六、剔除范围（实质理由，非工作量取舍）

- **不加权**：负责人已裁定，两条否决理由（只加权评分不动 conformal 会让两个数字互相打架；
  weighted conformal 要求似然比而时间衰减是启发式）原样执行，本轮不重新论证也未偷偷实现。
- **时间窗不参与区间生成**：裁定说的是"分层报告"。让窗边际参与区间选择会改变部署行为，
  且当前工况轴（regime）才是既有的选择依据；`purpose='REPORT_ONLY'` 是这条契约的机器可读形式，S5 守它。
- **不给分层评分做覆盖保证**：累计窗互相包含，本来就不承载保证，字段里写死 `DESCRIPTIVE_ONLY` 并在界面自曝。
- **窗口边界固定为 3/6/12 个月**：暂不做成可配置项——没有实测证据说明哪种切法更合适，
  加配置只是把判断推给使用者。改边界只需动 `TIME_WINDOW_EDGES_DAYS` 一个常量。

#### 七、实测门与退出码（均单独落盘后回读）

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-r53-windowed-metrics` | **0** | Python `Ran 9 tests, OK`（2.0 s）+ 界面 7/7 |
| 反例 A–J | **1** ×10 | 逐条对应上表 |
| `test:v66-r47`（确定性）/ `r51` / `r54` / `r55` / `r56` / `r57` | **0** ×6 | 同改 `training.py` 的相邻门无回归；**R47 尤其关键**——新增时间列没有引入墙上时钟依赖 |
| `test:v66-r55-model-acceptance`（Electron）、`test:v62-h5-uq` | **0** | 不确定性链相邻门 |
| `i18n:check` / `design:lint` / `inline-handler-census` / `node --check` | **0** | 渲染层门 |

新门已接进链：`package.json` 新增 `test:v66-r53-windowed-metrics`（Python + Node 两半），并接入
`test:v65-heavy`（`verify:nightly` 由它带上）。

#### 八、顺带发现两处（都不属于本条，各自留证）

- **`ml/tests/` 是不在任何链上的孤儿目录且已经是红的**：`test_v55_validation.py` 在 **HEAD 版源码**上
  就 exit 1（已用 `git stash` 把 `training.py`/`conformal.py` 退回 HEAD 复跑坐实与 R53 无关）。
  根因是后来的收紧让旧夹具失效——夹具用 `validation_group_field='batch_code'`，而 `set_schema`
  已改为 `group_batch` 必须用真实 `_production_batch_id`。`package.json` 与 `scripts/` 里没有任何一处
  引用 `ml/tests`，这条红从未被任何门看见。**已另立 R58**，本条不代修。
- 🔴 **`git stash` 会把 LF 文件整包转成 CRLF**（本仓库 `core.autocrlf` 生效）：上面那次 stash/pop
  之后 `ml/engines/conformal.py` 从 LF 变成 CRLF，`cmp` 报"line 1 char 66 differ"，`git diff` 会变成
  整文件重写。内容一字未变，已还原为 LF（现在 diff 是干净的 +69 行）。**用 stash 做改前对照之后，
  必须回头核一遍行尾**——否则会带着一个"整文件都改了"的假差异去跑门，而完整门里的工作区守卫
  正是按前后快照判 74 的。

#### 九、四轴声明

- 仓库实现/测试：**部分**。新门两半 exit 0、十组反例各自 exit 1 且红在预期断言上、相邻 ML 与渲染层门
  无回归；**完整 `npm run verify` 未取得 exit 0**——阻点与 R55 同一个：R52 在飞的
  `expectedPredictionObservations` 800→820 与 `test/v65-s2-seed-entry.js` 里硬断言 `=== 800` 冲突，
  文件在对方手里，本条不代改。闭合条件同 R55：R52 收口后在工作区静止的窗口补跑一次。
- 运行时可达：渲染函数在门里真执行，但**未跑 Electron 页面旅程**，本条不作运行时声明。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R55 · 上线模型固定 200 轮在低信噪比数据上过拟合（2026-09-08，Claude Opus 5 / 高推理强度）

按负责人 2026-09-08 的方向 C 裁定实施，选型不重新论证。文件所有权：`ml/engines/training.py`、
`src/services/model-registry-service.ts`、`test/v66-r55-boost-earlystop.py`、
`test/v66-r55-model-acceptance.js`、`test/v66-r54-boost-round-parity.py`（同口径改造）、`package.json`。

#### 一、交付形状

每折早停得 `best_iteration` → 取**中位数**作代表轮数 → **折内评估与最终全量模型都用这个轮数、
都不早停**。`XGB_BOOST_ROUNDS = 200` 的角色由"固定轮数"收窄为"轮数上限"，新增
`XGB_EARLY_STOPPING_ROUNDS = 20`（探针耐心）与 `XGB_MIN_BOOST_ROUNDS = 10`（下限，越界如实上报 `clamped`）。

- **早停探针只用来读一个标量**：`_select_boost_rounds()` 的 booster 不返回、不产指标、不进 OOF、
  不落上线工件。泄漏面因此只有"轮数由折内验证信息选出"这一点，**不是把验证行喂给部署模型**。
- **顺序有讲究**：先用基础参数选轮数，再让超参搜索在**这个轮数**上比较候选。反过来（按 200 轮搜、
  再选轮数）选出的是"另一个估计器的最优超参"，正是 R54 定案要避免的事。
- **分位数模型不跟随代表轮数**：它是在平方误差目标上早停选出来的，移植到 pinball loss 没有依据。
  q10/q90 的折外与全量两侧都用上限轮数，**两侧同口径**，不产生证据/模型错配（已写进
  `boost_rounds.quantile_models_note`）。
- **乐观如实声明**：`metrics[target].boost_rounds.metric_optimism = 'ROUNDS_SELECTED_ON_CV_FOLDS'`
  加人话说明，成例照 R51 的 `sample_weighting.metric_weighted`。

#### 二、实测：R² 从负数变成略正（**这正是预期，不是"模型可用了"**）

同一份 160 条低信噪比语料（与 R54 同构夹具）：

| | 折内实际建树 | 全量建树 | 公布 MAE | 公布 R² |
|---|---|---:|---:|---:|
| 修前（R54 定案态：折与全量都固定 200） | 200 ×5 | 200 | 8.5961 | **−0.1697** |
| 修后（代表轮数 16） | 16 ×5 | **16** | **7.7011** | **+0.0505** |

折内早停的 `best_iteration` 为 `[16, 27, 1, 29, 4]`，中位数 16（未触下限，`clamped=false`）。

🔴 **必须防的误读，实测坐实**：R² 只是从 −0.1697 爬到 +0.0505。**21–49 棵树即够本身就说明这份语料
信噪比低**，早停修好的是"公布的数描述的是不是上线的那个模型"，**不是"这个模型能用了"**。
下面那条验收口径正是拦这个的，它**完全不看轮数怎么选**。

#### 三、验收口径：模型必须打败均值基线才允许上线

- **计算与公布在训练侧**：`metrics[target].acceptance = {criterion:'beats_mean_baseline',
  rule:'cv_r2 > 0', r2, passed, blocking:true, reason_code}`，未通过时训练日志当场自曝。
- **阻断在注册/晋级路径**：`model-registry-service.verifyRun()` 是注册、验证、审批、激活与
  模型卡/发布结论**共用**的证据核验入口，R² ≤ 0 在这里直接抛错。选这里是因为**那才是"上线"
  这个动作本身**；训练侧只公布不阻断，因为训练出一个差模型并不等于把它推上线。
- **零迁移、零新 IPC**，判据与既有"必须有有限 R² 指标"那条并列，且两者原因码分开（S5 守）。

#### 四、反例逐条实跑（六组，每组单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 🔴 **CV 早停选了轮数，但最终全量仍固定 `XGB_BOOST_ROUNDS`**（本条要拦的捷径） | **1** | R55 S3/S4；R54 S2/S3 |
| B | 折内评估模型的轮数改由验证折决定（带 evals + 早停） | **1** | R55 S1/S4/S5；R54 S1/S2/S6 |
| C | 代表轮数改取最大值而非中位数 | **1** | R55 S2 |
| D | 悄悄乐观：删掉 `metric_optimism` 声明 | **1** | R55 S2 |
| E | 验收口径恒真（`passed` 写死 True） | **1** | R55 **S7**（S6 在主夹具上是通过态，抓不住——见下） |
| F | 摘掉 `verifyRun` 里的 `r2 > 0` 判据（重新 `tsc` 后跑） | **1** | 验收口径 JS 门 S2 |

- **S0/S1 是防恒真护栏**：先证明本夹具上早停确实选出远小于上限的轮数（16 < 100）、且该轮数造出的
  模型与 200 轮模型的预测差 / 标签跨度 > 3%。R54 已实测良性语料上 4/5 折跑满 200 轮、预测差恰为 0
  ——那种夹具下本门恒真。
- **S7 是被反例 E 逼出来的**：主夹具修完 R² 是**正**的，`passed=False` 那条路没人走过，S6 只证了通过态
  （[[vacuous-assertions-on-unforced-paths]]）。S7 另跑一份**标签与特征完全无关**的纯噪声语料，实测
  R² = **−0.1205**、`passed=false`、`reason_code='MODEL_LOSES_TO_MEAN_BASELINE'`，失败分支被真正走过。

#### 五、R54 门的同口径改造（守能力不守实现）

R54 的 S1/S2/S3/S6 原来把"同一个估计器"钉在**常量 200** 上，R55 落地后会整片转红——但转红的原因
是"那个数不再是 200"，不是能力丢了（[[gates-guard-capability-not-implementation]]）。已改为：

- 上线口径轮数从 `metrics.boost_rounds.selected` 读，不再硬编码常量；
- 调用按"是否被验证折操控"分成**探针**与**生产**两类，S1 允许探针存在但要求它**必须跑在折规模数据上、
  必须同时带 evals 与 early_stopping、且不多于折数**——半吊子早停与全量早停一律视为回归；
- S2/S3/S6 只对生产调用断言身份同一，S6 的重算改用代表轮数。反例 A/B 实跑确认 R54 门仍然能红。

#### 六、剔除范围（都给实质理由，不是工作量取舍）

- **不给分位数模型选轮数**：代表轮数来自平方误差目标的早停，对 pinball loss 没有依据；两侧同用上限
  即无错配。要给分位数模型选轮数是另一个命题（需要各自的早停指标）。
- **不动 K-Means 簇子模型的 60 轮**：沿用 R54 的结论，它不参与 CV 评估、预测期用同一份工件，不存在
  证据/模型错配。
- **不把验收口径接进预测输出**：让 R² ≤ 0 的目标在 `predict` 侧拒答会改动预测结果结构（撞 v62-g1
  golden 与既有 abstain 语义），而"上线"这个动作在本仓库就是注册/晋级/激活，判据接在那里更准。
- **不加"源码里不得再出现 `XGB_BOOST_ROUNDS`"这类正则门**：它现在是合法的上限常量，守它就是守实现。

#### 七、实测门与退出码（均单独落盘后回读）

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `test/v66-r55-boost-earlystop.py` | **0** | `Ran 8 tests`，`OK`，4.7 s |
| `electron test/v66-r55-model-acceptance.js` | **0** | 5/5 |
| `npm run test:v66-r54-boost-round-parity`（改造后） | **0** | `Ran 6 tests`，`OK`，1.5 s |
| `test:v66-r47` / `r51` / `r56` / `r57` | **0** ×4 | 同改 `training.py` 的相邻门，无回归 |
| 反例 A–F | **1** ×6 | 逐条对应上表 |
| `npx tsc` | **0** | 反例 F 前后各一次 |

新门已接进链：`package.json` 新增 `test:v66-r55-boost-earlystop`（Python + Electron 两半），并接入
`test:v65-heavy`（`verify:nightly` 由它带上）。

#### 八、顺带发现并修好的一处既存红（非本条引入，非 R50 破坏）

完整 `verify` 首跑 exit **1**（工作区快照零差异，**不是 73/74**），停在
`test:v63-q1-runtime-mode-a1`：`主运行器必须注入运行模式领域依赖`。

归因：该门是一条**整段正则** `await runRuntimeModeA1\(\{[\s\S]*?R, testDir, path, fs, C,[\s\S]*?\}\);`。
`[\s\S]*?` 让它可以从 `runRuntimeModeA1` 的调用头一路匹配到**另一个调用点**的依赖行——而
`runRuntimeModeA1` 自己的调用从 `6b0ba5e`（2026-08-06）起就带着 `dbMod`，与正则里写死的
依赖串并不一致。也就是说**这道门从那天起就没真正检查过被它点名的调用点**，一直靠文件下方
另一处同形字符串蒙混通过。R50 把那处唯一剩下的同形串改成 `R, testDir, path, fs, dbMod, graphRepo, C,`
之后，门当场转红——**红得对，但原因不是 R50 破坏了什么，是这条断言本来就没在守它声称的东西**。

已就地做实而不是把正则改宽（同 [[gates-guard-capability-not-implementation]]）：先切出
`runRuntimeModeA1` 那一个调用点，再逐个断言依赖在场；领域按需增删依赖不再误伤，缺依赖仍当场红。
**反例 G**：从该调用点摘掉 `testDir` → exit **1**，报 `必须给运行模式领域注入依赖：testDir`；还原后 exit 0。

**同型第二处（首跑被上游红挡住、第二跑才冒出来，[[long-chain-upstream-red-hides-downstream]]）**：
`test:v63-q1-h1-quality-gate` 把依赖串写死成 `R, testDir, path, fs, C,`，**一字不能多**。
R50 给该领域补注入 `dbMod`（SH1 落库往返此前整段被 catch 吞成 skip、从未真正执行过）与
`graphRepo` 之后，能力更完整了，这条断言却因为守的是字面形状而转红。同样改为切调用点 + 逐依赖断言，
并**补一条 R50 的收口条件**：`dbMod` 缺席必须当场红（那正是 R50 修的那个洞）。
反例两组：摘 `dbMod` → exit **1**（报"否则 SH1 落库往返会被吞成 skip"）；摘 `testDir` → exit **1**；还原后 exit 0。
顺带把 `test/v63-q1-*-contract.js` **全量扫了一遍**，无其它同型红点。

#### 九、完整 `verify` 五次实跑：**未取得 exit 0**，阻在他人在飞的改动上（逐次归因）

退出码一律单独落盘后回读，**后台通知五次全报 "exit code 0"、落盘实为 `1`**——通知报的是外层复合命令
（[[background-notification-exit-code-lies]]，本轮第五次复现）。五次运行前后 `git status` 快照**均零差异**，
所以没有一次是 73/74 那类假红。

| # | 落盘退出码 | 停在 | 归属 | 处理 |
|---:|---:|---|---|---|
| 1 | **1** | `test:v63-q1-runtime-mode-a1` | **既存红**（正则跨调用点误匹配，自 2026-08-06 起就没在守它点名的调用点） | 本条修好，见上一节 |
| 2 | **1** | `test:v63-q1-h1-quality-gate` | R50 收口的连带（门守字面依赖串） | 本条修好，见上一节 |
| 3 | **1** | `test:v64-u234-ui`（`waitForFunction` 40 s 超时） | 环境 | 单跑 **18/18 exit 0** |
| 4 | **1** | `test:v64-b1-model-default`（同一处遮罩等待，40 s 超时） | 环境 | 单跑 **11/11 exit 0** |
| 5 | **1** | `test/v65-s2-seed-entry.js:55` 断言 `predictions === 800` | 🔴 **R52 在飞的改动** | **不动，交回 R52** |

- 第 3/4 次是**同一个等待**（管理员初始化后遮罩必须 40 s 内消失）在链上**两个不同的门**上超时，
  各自单跑都 exit 0 且"页面无未捕获错误"，两次卡点还不一样 → 判为完整链下的启动竞争，**不是确定性渲染层红**。
  顺带排除残留进程：机器上仅有的两个 node 进程启动于 2026-09-04，是常驻进程不是上轮电子残留。
  **超时不等于通过**，故仍按未取得 exit 0 记录。
- 第 5 次是**真断言红，且明确不属于本条**：R52 已按负责人裁定把 `seedFactoryService` 的
  `expectedPredictionObservations` 由 800 上调至 820（工作区 diff 可见），而 `test/v65-s2-seed-entry.js`
  仍硬断言 `keyCounts.predictions === 800`。R52 当前是 🔄、文件正在对方手里，**本条不代改**——
  越界改动会与在飞任务撞车，也不该由 R55 替 R52 决定那条断言改成 820 还是改成下界。

**结论**：本条自己的门与相邻门全绿，完整门的 exit 0 **挂账**，闭合条件是 R52 收口后在工作区静止的窗口里补跑一次。

#### 十、四轴声明

- 仓库实现/测试：**部分**。新门两半均 exit 0、六组反例各自 exit 1 且红在预期断言上、相邻 ML 门（r47/r51/r56/r57）
  与改造后的 R54 门无回归、`tsc`/文档门 exit 0；**完整 `npm run verify` 未取得 exit 0**，五次归因见上节，
  阻点不在本条改动上。
- 运行时可达：本条未涉及 Electron 页面旅程，**不作声明**（JS 半边只跑服务层，不算旅程证据）。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R50 · SH1 落库段 `dbMod` 未注入导致整段静默 skip（2026-09-08，Claude Sonnet 5 / 中等推理强度）

**裁决：补齐依赖注入，并新增硬失败反例锚点，不满足于「不再打印警告」。**

#### 一、根因

`test/run-tests.js:762-765` 调用 `runH1QualityGate({...})` 时只传了 `R, testDir, path, fs, C` 及若干断言辅助函数，没传 `dbMod`/`graphRepo`；[test/domains/h1-quality-gate.js](../../test/domains/h1-quality-gate.js) 的 `run({...})` 参数解构（原 4-7 行）同样没列这两个名字。文件内部第 150 行 `sh1db = dbMod.initDatabase(sh1Path)` 与第 156 行 `graphRepo.upsertField(...)` 因此引用了函数作用域里从未声明的标识符——JS 里访问未声明标识符必抛 `ReferenceError`（非全局，`typeof` 之外的直接引用不安全）。该行恰好包在 `try { sh1db = dbMod.initDatabase(sh1Path); } catch (e) { console.log(警告) }` 里，异常被吞、`sh1db` 保持 `null`，触发 `if (!sh1db) { skip('SH1 落库段建库失败'); }`——SH1-15（`loadFieldMeta`）、SH1-16（`persistAssessment`→`getAssessment` 往返）、SH1-17（落库 FK 安全）三项断言从未真正跑过，只留一条"⚠ SH1 建库失败"警告和一条 skip 记录，容易被当成"环境限制"忽略。

非 E1 引入；E1 完成记录称"已作为独立任务登记"但当时并未落地，由 2026-09-07 独立复核补立为 R50。

#### 二、修法

1. [test/run-tests.js](../../test/run-tests.js) 第 762 行调用处补传 `dbMod, graphRepo`。
2. [test/domains/h1-quality-gate.js](../../test/domains/h1-quality-gate.js) 的 `run({...})` 参数解构同步补上 `dbMod, graphRepo`。
3. **新增 SH1-0 反例锚点**（落库往返段最前面）：显式断言 `typeof dbMod !== 'undefined' && dbMod && typeof dbMod.initDatabase === 'function'`、`graphRepo` 同理。`typeof` 对未声明标识符安全（不抛），据此把"依赖没注入"（本条 bug 的真实成因，必须是硬失败）与"依赖已注入但建库因环境原因真的失败"（仍走原有 try/catch → skip，合理保留）两种情况分开——前者今后再犯不会再被 catch 静默吞成 skip。

#### 三、反例逐条实跑收据（回退后必须真红，已实测；退出码单独落盘 `/tmp` 后回读）

Electron 主回归 `test/run-tests.js` 用 `node -e` 里的 `spawnSync(require('electron'), ['--no-sandbox', 'test/run-tests.js'], {cwd, encoding:'utf8'})` 起——PowerShell/Bash 直接跑 `electron ...` 会拿到空日志加假 exit 0，此前已在其它任务上踩过。

1. **仅补依赖注入（尚未加 SH1-0 锚点）**：`test/run-tests.js` + `h1-quality-gate.js` 解构均已修，跑一次确认 SH1-15/16/17 变绿——`通过 1188 / 失败 0 / 跳过 21 / 共计 1209`，exit **0**（落盘 `h1_fixed.exit`）。
2. **加上 SH1-0 锚点后复跑（修复仍在）**：SH1-0/15/16/17 全部 `✓`，`通过 1189 / 失败 0 / 跳过 21 / 共计 1210`，exit **0**（`h1_fixed2.exit`）。
3. **反例：把 `test/run-tests.js` 调用处的 `dbMod, graphRepo` 摘掉**（`h1-quality-gate.js` 的解构与 SH1-0 断言均保留不动）复跑：
   - `SH1-0 落库段依赖注入...` 显式标红 `✗`，断言消息为`dbMod 未注入或缺 initDatabase：...（R50）`；
   - 紧随其后仍能看到原始症状复现：`⚠ SH1 建库失败: Cannot read properties of undefined (reading 'initDatabase')` + `⊘ SH1 落库段建库失败`（skip）——证明"依赖没注入"与"建库真的失败"这两条路径在同一次反例里都被触发，前者现在不再被后者的 skip 掩盖；
   - 整个进程 **exit 1**（落盘 `h1_broken.exit`，回读确认非 0），失败清单第 1 条即 `SH1-0`。
4. **恢复修复后终验**：`test/run-tests.js` 调用处与 `h1-quality-gate.js` 解构均还原，复跑：SH1-0/15/16/17 全绿，`通过 1189 / 失败 0 / 跳过 21 / 共计 1210`，exit **0**（`h1_final.exit`）。

四轮运行里出现的 `[DB Migration] 应用 v43/v44/v47/v48/v50 失败，已回滚` 等 ERROR 级日志，逐条核对均为**其它既有域**（v43/v44/v47/v48/v50 迁移可靠性反例、O1b 脱敏防御纵深）的**预期内**负向断言输出，与 R50 无关，未计入失败。

#### 四、四轴声明

仅第一轴（仓库实现/测试）推进：SH1-15/16/17 落库往返与 `loadFieldMeta` 现在真实执行并通过；新增的 SH1-0 锚点防止同类"依赖注入缺失被 catch 吞成 skip"的回归再次不可见。第二轴（运行时可达）未评估——本条是 Node/Electron 测试harness 内部的依赖注入修复，不改变渲染层或生产 IPC 路径。第三、四轴不外推，继承既有结论。

---

### R52 · `test:v65-heavy` 链上两处既存红（②已修复／①已按负责人裁定的路径 A 修复）（2026-09-08，Claude Sonnet 5 / 中等推理强度）

**裁决：②在本次任务范围内修复并给出双向收据；①按指示不自行拍板，只交出根因与两条路的成本/证据。负责人 2026-09-08 裁定走路径 A，①在本节续篇内按裁定完成并验收。**

#### 一、②`test:v65-r41-evidence-mv` 的 `ERR_CONNECTION_REFUSED`

**根因**：[test/v65-r41-evidence-mv-coverage.js](../../test/v65-r41-evidence-mv-coverage.js) 用独立子进程跑 `dist/tools/seed-factory/cli.js` 生成 40 天夹具语料，该 CLI 内部 `seedFactoryService.generate()` 经 `historianImportService.confirmWindows('ml_pool')` 真实调用 `mlBridgeService.trainFromSamples()`（POST `/train`）。这条 ML 侧车前置此前既没有在链里声明也没有被拉起——子进程直连生产默认地址 `http://localhost:17765`，本机没有常驻侧车时以 `net::ERR_CONNECTION_REFUSED` 退出码 1 收场。补跑还发现同一条子进程在经济模块 E1/E2 下线后还缺第二处前置：`seedFactoryService.generate()` 只在 `isEconomicsEnabled()` 为真时才建 `economic_calculation_runs`（ACTUAL 经济核算），而本门 `publishSeedEvidenceSnapshots()` 的候选查询硬依赖这张表，经济开关默认关闭后会改抛 `R23 没有可用于真实 v2 证据链的 ACTUAL 经济任务`——与同链 `v65-s3-timeline.js`/`v65-s12-delivery.js` 已经踩过并修过的坑（见其文件头 E2 注释）完全同型，只是 R41 这个门当时没有跟着补。

**修法**：不拉起真实 Python 侧车（本门只消费 `/train` 的写入回执，不调用 predict），改用同链兄弟门已经在用的 [test/helpers/v65-ml-contract-stub.js](../../test/helpers/v65-ml-contract-stub.js) 隔离本机 HTTP 合约桩——桩把 `NODE_ENV=test`/`COGNIPLANT_TEST_ML_SERVICE_URL` 写回 `process.env`，经 `generateFixtureCorpus()` 的 `{ ...process.env }` 原样透传给 CLI 子进程；同时在文件顶部补 `process.env.COGNIG_ECONOMICS = '1'`，口径与 `v65-s3-timeline.js`/`v65-s12-delivery.js` 一致。

**收据**：`npm run test:v65-r41-evidence-mv` 实测 exit **0**（退出码写入临时文件后回读确认为 `0`，非终端目测），六项断言 R41-001~006 全 `ok:true`，`result:"GREEN"`，`snapshots_total:36`、`blocked:0`。

#### 二、①`test:v65-s3-s5-corpus` 的 `trust_score` 有效样本 798<800——根因诊断（不拍板，交负责人裁定）

**未改动任何断言或阈值**，按指示只做归因与取证。复跑 `npm run test:v65-s3-s5-corpus`（3 年语料，独立进程）复现同一个数：798，与 R52 登记一致。语料库未清理，直接查询坐实链路：

1. `prediction_observations` 原始生成行数 = 800（`expectedPredictionObservations: 800`，[src/tools/seed-factory/service.ts:795](../../src/tools/seed-factory/service.ts)，与门槛 800 零冗余）。
2. `ml-readiness-service.ts` 对 `trust_score` 的实时口径（`closed_loop_prediction_events`）要求 `predicted_lower/upper/actual_value` 均非空 **且** 批次 `status='confirmed'` **且** `data_quality_grade IN ('A','B')`。实查这 800 行中恰有 **2 行**（`V65_SYNTHETIC_DEMO-PRED-000274`/`-000701`）挂在同一个批次 `V65_SYNTHETIC_DEMO-BATCH-001402` 上，该批次在数据库里的真实 `data_quality_grade` 是 **`D`**——被实时口径正确剔除，798 = 800 − 2，且对剩余 798 行做 `(batch_id, field, observed_at)` 去重 0 冲突（`unique dedup keys === filtered rows === 798`），证明**不是去重碰撞**，是纯粹的准入过滤丢失。
3. 顺藤摸到根因：[src/tools/seed-factory/service.ts](../../src/tools/seed-factory/service.ts) 的 `createPredictionObservations(batches, taskIds, plan)`（约 2645 行）用调用方传入的**内存快照** `batches: BatchRef[]` 的 `.grade` 字段（`'A'|'B'|'C'`，建批次时按 `n%20/n%10/n%7` 公式一次性写死）做准入判断（`batch.grade === 'A' || batch.grade === 'B'`）。但在它之前执行的 `ensureTrainingQualityAssessments(batches)`（约 2262 行）会为 R24 缺陷夹具（`clock_skew`/`export_gap`/`drift`，分别注入在第 200/400/700 天附近各一个批次）调用 `assessQuality`/`persistAssessment` 后再 `batchLineageService.refreshQualityGrade(batch.id)`——这一步按 M7 口径取批次受控范围内**最差评估等级**重算并**回写数据库**的 `data_quality_grade`（可能是 `D`，`BatchRef.grade` 的类型定义里甚至没有 `'D'` 这个值），但**从不回写内存里的 `batches[i].grade`**。于是 `createPredictionObservations` 用的是建批次时的旧标签，把一个此后被判定 D 级的批次当 A/B 批次继续用于生成预测观测。

**结论**：门槛 `trust_score: 800`（`ml_readiness_configuration`，[src/tools/seed-factory/service.ts:1038](../../src/tools/seed-factory/service.ts)）是显式冻结的可追溯配置动作，与其余能力门槛（`ml_train:1000`、`mechanism:20000` 等）同类，**未发现任何门槛本身不成立的证据**——798 的缺口是生成器内部一个批次质量等级"内存快照过期"的时序缺陷，与语料规模无关（`admittedTasks` 覆盖的批次数 × 目标字段数远超 800 需求，实测可用批次 426 个 × 4 目标字段 = 1704 个组合上限）。

**两条路的成本与证据，供裁定**：

- **路径 A（修生成器时序缺陷，推荐）**：把 `createPredictionObservations` 的准入判断从内存快照 `batch.grade` 改为读当时数据库里已定案的 `data_quality_grade`（或在 `ensureTrainingQualityAssessments` 回写 DB 的同时同步回写内存快照），使 800 行原始生成量真正对应 800 个有效 A/B 组合。成本：`src/tools/seed-factory/service.ts` 内一处准入判断的小改动 + 一轮 3 年语料重跑验证（`npm run test:v65-s3-s5-corpus` 单跑约数分钟）。**风险提示**：修完后有效样本预计恰好落在 800（零冗余，仍是贴着门槛走），建议顺带把 `expectedPredictionObservations` 从 800 上调出安全冗余（如 820），避免同类漂移下次再次卡线。
- **路径 B（论证门槛不成立）**：**未找到支撑证据**——`trust_score:800` 在代码里明确标注为"可追溯的配置动作种子，不是按当前行数临时计算的阈值"，与其它能力门槛同一批冻结；本次归因也证明缺口成因是生成器 bug 而非"800 本身对这个业务能力定得过高"。若要走这条路，需要产品侧就 TrustScore 能力的独立闭环预测事件下限重新论证，超出本次工程排查范围。

#### 三、①路径 A 修复与验收（负责人 2026-09-08 裁定后续）

**裁决执行**：负责人在上面两条路径里选定路径 A（修生成器时序缺陷），并同批裁定把 `expectedPredictionObservations` 由 800 上调至 820 留冗余——**门槛 `trust_score:800` 一个字未动**，调的只是夹具生成量，验收标准不变。

**修法**：[src/tools/seed-factory/service.ts](../../src/tools/seed-factory/service.ts) 的 `createPredictionObservations`（约 2645 行）不再用调用方传入的内存快照 `batch.grade` 做准入判断，改为在函数入口一次性查询 `SELECT id FROM production_batches WHERE status='confirmed' AND data_quality_grade IN ('A','B')`，把结果落进一个 `Set<string>` 后按 `admissibleBatchIds.has(batch.id)` 判定，与 `ml-readiness-service.ts:302-308` 的 `closed_loop_prediction_events` 实时口径（`status='confirmed' AND data_quality_grade IN ('A','B')`）逐字对齐——不只补齐 `grade`，连带把"批次是否已确认"也纳入准入（draft/ready_for_confirmation 批次的质量等级尚未定案，同样不该 admit，此前旧逻辑遗漏了这一半条件，只是恰好没被现有语料触发）。

**类型缺口处理**：负责人指出 `BatchRef.grade: 'A'|'B'|'C'` 没有 `'D'`，改读 DB 后要处理这个缺口。本次修法没有把 DB 里可能是 `'D'`/`null` 的 `data_quality_grade` 赋值给任何 `BatchRef.grade` 类型的变量——`admissibleBatchIds` 是独立的 `Set<string>`（装批次 id，不装等级值），从查询到使用全程不经过 `BatchRef.grade` 这个字段，因此不触发、也不需要放宽该联合类型。`npm run build`（含 `tsc`）exit 0 印证了这一点。

同一处改动把 `expectedPredictionObservations` 从 800 上调为 820（[src/tools/seed-factory/service.ts:797](../../src/tools/seed-factory/service.ts)），未改动任何其它文件。

**反例逐条实跑收据（回退后必须真红，已实测；退出码单独落盘后回读）**：

1. **正例（修复在场）**：`npm run test:v65-s3-s5-corpus`（3 年语料，独立进程，`electron --no-sandbox`）exit **0**（落盘 `r52_fix.exit` 回读确认）。报告 JSON 显示 `predictionObservations:820`、`predictions:{total:820,targets:4,months:36,incomplete:0}`，`readiness` 数组里 `trust_score` 能力 `effective_sample_count:820`（**全部 820 行有效，零损耗**，比路径 A 预期的"恰好卡在 800"更好——因为新准入集直接排除了 D 级批次对应的任务，循环轮转时用其余可用组合补满，而不是生成后再被过滤掉 2 行）。
2. **反例（`git stash push -- src/tools/seed-factory/service.ts` 摘掉修复，仅这一个文件回退到 HEAD）**：`npm run build` 先确认能编译（exit 0，摘除修复不改变类型形状），复跑同一个门：exit **1**（落盘 `r52_broken.exit` 回读确认为 `1`，非终端目测），报错为 `AssertionError [ERR_ASSERTION]: TC65-ASSERT-TARGET trust_score 有效样本不足: 798`——与 R52 原始登记的数字（798）逐位一致，证明反例复现的正是本条要修的那个缺陷，不是别的红。
3. **恢复**：`git stash pop` 复原修复，`npm run build` 重新编译 exit 0，确认工作区回到正例状态（[src/tools/seed-factory/service.ts:797](../../src/tools/seed-factory/service.ts) 仍是 820，`admissibleBatchIds` 准入逻辑仍在）。

**实测门与退出码**：

| 命令/状态 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run build`（修复在场） | **0** | tsc 通过，`admissibleBatchIds` 方案不触发 `BatchRef.grade` 类型缺口 |
| `npm run test:v65-s3-s5-corpus`（修复在场） | **0** | `trust_score.effective_sample_count=820`，`predictions.incomplete=0` |
| `npm run build`（反例：摘除修复） | **0** | 摘除不影响编译 |
| `npm run test:v65-s3-s5-corpus`（反例：摘除修复） | **1** | 同一断言、同一数字 798，复现原始红态 |
| `npm run build`（修复已恢复） | **0** | 终验 |

未额外复跑 `npm run verify` 完整门——本条改动是 `src/tools/seed-factory/service.ts` 内一处准入判断的局部逻辑修改，不改数据库结构、不改鉴权边界，但改变了共享的 `prediction_observations` 生成语义（`trust_score` 能力的数据契约），按分级验证规则属于 C 级上界，已跑对应专项 `test:v65-s3-s5-corpus`（含正反例双向收据）+ `npm run build`；`test:v65-heavy` 整链是否已无既存红见下方四轴声明与本次未单独复跑整链的说明。

#### 四、四轴声明

②仅第一轴（仓库实现/测试）推进：`test:v65-r41-evidence-mv` 现真实拉通 ML 侧车合约与经济开关前置，exit 0。①**本次已按负责人裁定的路径 A 完成修复并给出双向收据**：`createPredictionObservations` 的准入判断已从内存快照 `batch.grade` 改为读 DB 实时 `data_quality_grade`（与 `status='confirmed'` 一并对齐 `ml-readiness-service` 口径），`expectedPredictionObservations` 由 800 上调至 820，`npm run test:v65-s3-s5-corpus` 实测 exit 0（`trust_score.effective_sample_count=820`），反例复现原始 798/exit 1。仅第一轴（仓库实现/测试）推进——第二轴（运行时可达）未评估：本条是 Node/Electron 测试语料生成器内部的准入逻辑修复，不改变渲染层或生产 IPC 路径，也不改变 `ml-readiness-service` 在真实生产数据上的查询本身（该查询口径本就正确，本次只是让生成器的产出与之对齐）。第三、四轴不外推，继承既有结论。`test:v65-heavy` 整链此前另一处红点（R41）已在②修复，本条①修复后链上两处既存红均已解决，但本次未单独复跑 `npm run test:v65-heavy` 整链或 `npm run verify` 完整门，如实记录、不外推宣称整链/整门通过。

---

### R57 · GBK 控制台吞掉 ML 训练日志真实内容（2026-09-08，Claude Sonnet 5 / 中等推理强度）

**裁决：统一编码出口下沉到 `engines/common.py`，不改动任何日志文本。**

#### 一、根因定位

`ml/engines/training.py:773-774`（Excel 模板说明文案）与 `:2416`（`print(f'[ML] 训练完成: ... CV-R²={avg_r2}')`）等多处 `print()` 含上标 `²`（`\xb2`）。Windows 默认中文控制台是 GBK(cp936)，`\xb2` 在 GBK 下不可编码（本机实测 `'\xb2'.encode('gbk')` 直接抛 `UnicodeEncodeError`）。

`server.py` 顶部早已有"问题#9"的修复——模块加载时把 `sys.stdout`/`sys.stderr` `reconfigure(encoding='utf-8', errors='backslashreplace')`——但这层保护只在 `server.py` 自身进程里生效。`engines.training` / `engines.common` 会被 `server.py` 以外的入口直接导入，本仓库现成的反例就是 `test/v66-r47-uq-determinism.py`：它直接 `import engines.training`，从不加载 `server.py`，训练一完成执行到 `:2416` 的 `print` 就抛 `UnicodeEncodeError`，真实提示被吞、只留一段 traceback——但异常发生在训练 worker 内部被外层 `try/except` 吞掉，测试断言不检查这条打印，所以门本身仍 exit 0、6/6 全绿，危害完全在"排障时看不到真实日志"。

#### 二、修法

不改 `R²` 文本（改成 `R2` 只会把同一类问题挪到下一个非 GBK 字符，如 `°C`、希腊字母）。把重配置逻辑做成 `ml/engines/common.py` 的 `ensure_utf8_stdio()`，在模块加载时立即执行一次；`engines.common` 是 `training`/`predict`/`server` 等入口共同的最早导入点，任何直接或间接 `import engines.xxx` 的路径（包括测试）都会在拿到模块前先跑这一段。`server.py` 原地保留的顶层调用改为 `from engines.common import ensure_utf8_stdio; ensure_utf8_stdio()`，只做委托，不再重复实现（幂等，二次调用无副作用）。顺带清理 `server.py` 里因此变成死代码的 `import sys`。

- [ml/engines/common.py](../../ml/engines/common.py)：新增 `ensure_utf8_stdio()` 并在模块顶部调用。
- [ml/server.py](../../ml/server.py)：顶部重配置块改为委托调用；移除已无引用的 `import sys`。
- [test/v66-r57-log-encoding.py](../../test/v66-r57-log-encoding.py)：新增反例测试 TC66-R57-LOG-ENCODING。
- [package.json](../../package.json)：新增 `test:v66-r57-log-encoding` 脚本并接入 `test:v65-heavy` 链尾，不留孤儿门。

#### 三、反例逐条实跑收据（回退后必须真红，已实测）

1. **直接探针（子进程真实 GBK 控制台，未设 `PYTHONIOENCODING`/`PYTHONUTF8`）**：`git stash push -- ml/engines/common.py` 摘掉修复后复跑 `test/v66-r57-log-encoding.py`：
   - exit code = **1**（落盘 `/tmp/r57_broken.exit`，回读确认）
   - stderr：`UnicodeEncodeError: 'gbk' codec can't encode character '\xb2' in position 26: illegal multibyte sequence`
   - `git stash pop` 恢复后同一条测试转绿，exit code = **0**（`/tmp/r57_fixed2.exit`），2 项断言全 `ok`。
2. **真实训练路径（与任务描述完全同型的复现）**：同样 `git stash` 摘掉修复后复跑 `test/v66-r47-uq-determinism.py`：
   - 进程整体 exit code 仍为 0（6/6，与 list.md 原始记录一致——异常被训练 worker 的外层 `try/except` 吞掉，不影响测试断言）
   - 但日志里 4 次出现 `UnicodeEncodeError: 'gbk' codec can't encode character '\xb2' in position 35: illegal multibyte sequence`（**position 35 与本条任务描述实测数字逐位一致**），且全程未出现 `训练完成` 字样——真实提示被吞的现象被完整复现。
   - `git stash pop` 恢复修复后复跑：0 次 `UnicodeEncodeError`，日志里能看到完整的 `[ML] 训练完成: ['r47_f_out'] 样本=90 CV-R²=0.9695`。

#### 四、实测门与退出码（单独落盘后回读）

- `TC66-R57-LOG-ENCODING`：`.\ml\.venv\Scripts\python.exe test\v66-r57-log-encoding.py`，exit 0（`/tmp/r57_final.exit`），2/2 通过；`npm run test:v66-r57-log-encoding` 复跑同样 exit 0。
- 回归复检（确认本次改动不影响既有 R 系列）：`test/v66-r47-uq-determinism.py`（exit 0，6/6）、`test/v66-r51-fit-weight-parity.py`（exit 0）、`test/v66-r54-boost-round-parity.py`（exit 0）、`test/v66-r56-no-silent-holdout-fallback.py`（exit 0）——四者日志里此前会崩溃的 `[ML] 训练完成: ... CV-R²=...` 打印现在均正常输出，`grep UnicodeEncodeError` 命中数为 0。
- `ml/server.py`、`ml/engines/common.py`、`ml/engines/training.py` 三文件 `py_compile` 通过。
- 直接以 `ML_PORT=17766` 启动 `server.py` 冒烟：`/health` 返回 `{"status":"ok","readiness_code":"ML_READY","model_loaded":true,...}`，确认移除顶层重复代码块与 `import sys` 后服务仍正常启动，无回归。
- 未跑完整 `npm run verify`：本次改动是纯 Python ML 侧车的日志编码出口，不触达数据库迁移、鉴权、跨模块 IPC 契约或渲染层，按分级验证规则属于 C 级（局部逻辑，未改变共享行为契约），已跑对应专项 + 相邻 R 系列回归，未额外触发共享行为或数据契约变更。

#### 五、四轴声明

仅第一轴（仓库实现/测试）推进：`ensure_utf8_stdio()` 已交付并通过反例验证。第二轴（运行时可达）未评估——本条不涉及 Electron 渲染层或 IPC 路径。第三、四轴不外推，继承既有结论。

---

### R56 · holdout 回退段不可达（2026-09-08，Claude Opus 5 / 高推理强度）

**裁决：退役删除，不接进链。** 理由是"命题不成立"，不是工作量——详见下面第二条。

#### 一、不可达的双重证据

`_train_worker` 里原有三段并列的 `metrics[target]` 赋值：

1. `if cv_maes:` → 正常 CV 指标（`validation_available: True`）
2. `if target not in metrics and not validation_info['available']:` → 如实报 `available=False` ＋ 原因文本
3. `if target not in metrics:` → **holdout 回退**：取末尾 20% 跑一次，写成 `validation_mode:'holdout'`、`validation_available: True`

**路径证明**：`_build_validation_splits` 的 `info['available']` 初值为 `False`，**七条早退分支无一改写它**（样本 < 10、KFold 缺失、group 字段缺失/空值/批次不足 2/跨集泄漏/切分异常、time 字段缺失/不可解析/窗口不足/切分异常），唯一置真处是函数末尾的 `info.update({..., 'available': bool(splits)})`。所以 `available=True ⟺ splits 非空`；而 splits 非空时每折都**无条件**追加 `cv_maes`（唯一的 `break` 需要一个 `set_schema` 已经拒绝的 model_type）。两边夹死：`available=True` 走第 1 段，`available=False` 走第 2 段，**第 3 段永远进不去**。

**实证**：不改源码，跑 **26 组配置**只看 `metrics[target]['validation_mode']`——`n=5/6/9/10/11/12/15/40/120`（跨 `<10` 边界）、五种算法各配 `n=40` 与 `n=9`、`group_batch` 的四种字段变体、`time_rolling` 的字段缺失/不可解析/正常、以及越界折数。**`holdout_hits = []`，无一产出 `'holdout'`。**（其中 4 组 `group_batch` 与 1 组越界折数在 `set_schema` 就被拒，不构成反证，已单独标注。）

#### 二、为什么是退役而不是接线

紧邻的第 2 段自带注释，已经把设计意图写死了：

> 结构化验证不可用时，仍允许训练最终模型，**但不能把一次普通 holdout 当作 group/time 验证结果**。用户必须显式修正字段或选择 `random_kfold`。

而第 3 段做的恰恰是这件事——它把一次末尾 20% 切分写成 `validation_mode:'holdout'` **并把 `validation_available` 写成 `True`**。把它接进链，等于在"用户明确要求跨批次/跨时间验证但字段不齐"的场合，回送一个看起来可用的验证结论。**这是制造虚假的工业验证证据，不是补一条回退路径。**

所以第 3 段是那条设计决定落地之前的残留，与现行契约直接冲突。删除，并在原处留下 16 行注释记录不可达证明与退役理由。

**顺带清理的两处失效表述**（都是我自己前两轮写的，现在不再成立）：`XGB_BOOST_ROUNDS` 的 R54 注释里"CV 折、holdout 回退、超参搜索与最终全量"改为三处；R51 的 `sample_weighting.scope` 由 `cv_folds+holdout+hyperparam_search+final` 改为 `cv_folds+hyperparam_search+final`。R51/R54 的**完成记录不改**——它们是当时的不可变证据。

**删除没有留下孤儿**：`pyflakes` 对改前（HEAD）与改后逐条比对，7 条告警**完全一致**（`_num_finite`/`_compute_derivative_features` 未用导入、`_ce`、`p_cal`、f-string、`np`、`joblib`），全是既存项；`_w_head` 随块一起消失，无残留引用。

#### 三、门守的是能力，不是"那几行没了"

`TC66-R56-NO-SILENT-HOLDOUT-FALLBACK`（6 条）：验证不可用时必须如实报 `available=False`、`cv_folds=0`、**`mae`/`r2` 为空**（给出一个数就等于给出一个可被引用的结论）、并带结构化原因文本；全流程不得出现 `validation_mode:'holdout'`；同时**最终模型仍须训练出来**——S4 专门守这条，防止把"拒绝伪造验证"修过头成"拒绝训练"。

#### 四、反例两组实跑（均单独落盘退出码后回读）

| 反例 | 内容 | 落盘退出码 | 转红项 |
|---|---|---:|---|
| **B** | 把第 3 段加回来**并让它可达**（同时删掉第 2 段） | **1** | S2、S3（各 3 个 subTest）、S5、S6 |
| **A** | 把第 3 段加回来但保留第 2 段（**仍不可达**） | **0** | 无（全绿） |

🔴 **A 全绿是有意为之的覆盖边界，必须写明，不能当漏网**：本门守的是"不得产出 holdout 验证结论"这个**能力**，不是"那几行代码在不在"。死代码本身不产生错误结论，所以不该红；一旦有人把它**接通**，危害当场出现，B 就会拦下。代价是——**"有人把死代码加回去但不接通"本门抓不住**。这是按记忆里那条"门要守能力不守实现"做的取舍：不拿源码正则去补这个缺口，而是如实声明。

S5 是防恒真护栏：先断言三个用例**确实**走进了"验证不可用"分支（`available=False` 且 `cv_folds=0`），否则 S2/S3 会变成不测任何东西。反例 B 下 S5 也转红——正说明它在干活。

#### 五、实测门与退出码

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-r56-no-silent-holdout` | **0** | `Ran 6 tests`，`OK`，3.3 s |
| 反例 B / 反例 A | **1** / **0** | 见上表，A 的全绿是声明过的边界 |
| `npm run test:docs-truth` + `test:doc-links` + `git diff --check` | **0** | 文档门 |
| `npm run verify`（完整常规门） | **1** | ⚠ **未取得 exit 0，如实记录**。红点已证明不属于本条，见下 |

⚠ 🔴 **完整 `verify` 本轮未通过，但红点不是本条造成的，已用双向实跑坐实：**

- 失败点是 `test:v62-g1-characterization`（图谱叠加离线 golden），报 4 处偏移：
  `overlay.diagnostics` 里新出现 `EDGE_FLOW_FIELD_UNBOUND`（count 2），把数组整体挪位，
  `RECONCILIATION_RESIDUAL_LABELS_MISSING` 与 `ML_PREDICTION_RECORD_ABSENT` 顺度变化。
- **双向收据**：把本条的 `ml/engines/training.py` 与 `common.py` 用 `git stash` 退回后单独复跑该门（按纪律用
  `node -e` 里的 `spawnSync(require('electron'), …)` 并单独落盘 `r.status`），**退出码仍为 `1`、四处偏移逐字相同**。
- 归因：另一执行者正在推进的 **G2（状态 🔄）** 修改了 `src/services/graph-data-overlay-service.ts`，新增了该诊断码；
  `test/fixtures/v62-g1/offline-baseline.golden.json` 随之过期。**那是对方的文件、对方的 golden、对方的任务，
  本条不代改、不刷它的 golden**（刷不刷、怎么刷属于 G2 的归因职责）。
- 同一次 verify 里，**主回归套件已绿**：`通过 1164 / 失败 0 / 跳过 38`，共 `1202`；本条改动的影响面（ML 侧车训练链）
  由 `test:v66-r56-no-silent-holdout` 与 R45/R46/R47/R51/R54 一串单独覆盖。
- 本条的第一轴**挂账**：G2 收口、golden 重新冻结之后需补跑一次完整 `verify` 取 exit 0，才算闭合。

#### 六、剔除范围

- **不动第 2 段的行为**：它现在是"验证不可用"的唯一出口，本条只删第 3 段、不改它的字段与文案。
- **不加"源码里不得再出现 holdout 回退"这类正则门**：那是守实现不是守能力，且会把注释里的合法提及一起误伤（本条自己就留了 16 行含 `holdout` 字样的注释）。

#### 七、四轴声明

- 仓库实现/测试：**部分**。新门 exit 0、两组反例结论符合预期（B 红 / A 绿且边界已声明）、文档门 exit 0、主回归 1164/0/38；但**完整 `verify` 未取得 exit 0**，阻在并行进行中的 G2 造成的 `test:v62-g1-characterization` golden 过期上（已用 stash 双向坐实与本条无关）。待 G2 收口后补跑。
- 运行时可达：本条未涉及 Electron 编排与页面旅程，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R54 · CV 折早停与全量固定轮数，估计器仍不同一（2026-09-07，Claude Opus 5 / 高推理强度）

**归因先于修复。** 上一条完成记录里写的是"本轮未度量，不写结论"——本条先补度量。

#### 一、可复现红态收据

同一份引擎、两种语料，spy 住 `xgb.train` 逐次记录请求轮数、早停参数与**实际建树数**。

| 语料 | 折内实际建树 | 全量建树 | 公布 MAE（修前 → 修后） | 公布 R²（修前 → 修后） |
|---|---|---:|---|---|
| 良性（高信噪比，120 条） | 200 / 200 / 200 / **110** / 200 | 200 | 0.6896 → 0.6912 | 0.9558 → 0.9558 |
| 低信噪比（160 条） | **36 / 47 / 21 / 49 / 24** | 200 | 7.8716 → **8.5961** | **0.0109 → −0.1697** |

三条实测结论：

1. **`Booster.predict` 不按 `best_iteration` 截断**（实测 `predict(dvl)` 与 `predict(dvl, iteration_range=(0, num_boosted_rounds()))` 逐位相同）。所以早停的唯一效果就是"少建树"——折内模型是一个**树数完全不同**的估计器。代码里也没有任何地方读 `best_iteration`。
2. **低信噪比语料上折内模型系统性地更好**：五折的验证 MAE，早停模型 8.24 / 7.95 / 8.23 / 6.88 / 8.06，固定 200 轮 8.75 / 8.84 / 9.08 / 7.14 / 9.17——**每一折都更低，整体低 3–12%**。公布的 CV 指标描述的是一个比真正上线的模型更好的估计器。
3. 🔴 **后果不止是数字偏乐观，它跨过了判据线**：R² 从 `0.0109` 翻到 `−0.1697`。共同契约 §四-8 要求"复杂模型必须胜过基线"；修复前，一个**实际上输给均值基线**的模型可以带着正 R² 通过这条判据。

**交叉校验**：修复后引擎公布的 `8.5961` 与探针用"固定 200 轮"独立重训五折算出的均值 `8.60` 一致（逐折 8.75/8.84/9.08/7.14/9.17）。

**良性语料上这个缺陷不显形**（4/5 折跑满 200 轮、预测差恰为 `0.0`）。所以门的夹具必须用低信噪比语料，S5 会先把"早停在本夹具上真的触发"证出来——否则整门恒真。

**泄漏这一半，如实收窄**：早停轮数由验证折决定，而 `_calibration_mask = _oof_fold_ids == _calibration_fold` 把同一折的验证行当作 conformal 校准集，确实构成轻度泄漏。但实测该泄漏对 90% 残差分位数的**方向不一致**（五折里 4 折偏乐观、1 折偏悲观），而且本语料下 `conformal_method` 实为 `cqr_mondrian_oof`——区间来自**不早停**的 q10/q90 分位数模型，不受影响。**所以本条的实质危害是"公布指标描述错了对象"，不是"区间被泄漏压窄"**；后者未取得一致方向的证据，不写成结论。

#### 二、修法与口径

新增模块级常量 `XGB_BOOST_ROUNDS = 200`，作为提升轮数的**单一口径**。CV 折、holdout 回退、超参搜索、全量四处统一使用它，且**都不早停、都不传 `evals`**：

- CV 折主模型：去掉 `evals` 与 `early_stopping_rounds=20`；
- holdout 回退：原来是 `100 轮 + 早停 15`，两道缝一起堵（轮数不同 **且** 早停）；
- `_search_xgb_hyperparams`：新增 `num_boost_round` 形参，去掉 `100 轮 + 早停 15`。控速改由既有的 60 秒时间预算承担，实际评估了几组由 `n_evaluated` 如实上报——**宁可少评几组，不能评错对象**。

**明确不做的事**：不给最终全量模型加早停。那需要从训练数据里切一块验证集，无论切哪块都会把那批行泄进真正部署的模型。"上线模型是否该引入正则化/早停"是另一个命题（本轮实测 200 轮在低信噪比语料上确实过拟合），已另立 **R55**。

#### 三、反例逐条实跑（四组，均单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 折内恢复 `evals` + `early_stopping_rounds=20` | **1** | S1、S2、S6 |
| B | 折内轮数改成 60（与全量不同，但不早停） | **1** | S2、S6 |
| C | 搜索恢复 `100 轮 + 早停 15` | **1** | S4 |
| D | **反向假修**：给最终全量模型也加早停（会把验证行泄进上线模型） | **1** | S1、S3 |

S6 是本门的能力断言，不看实现：把每个折按**上线口径**（固定轮数、不早停、不传 `evals`）独立重训一次，平均 MAE 必须等于引擎公布的 `metrics.mae`。修复前引擎公布 `7.8716`、上线口径实为 `8.5961`，这条必红——反例 A/B 实跑确认。

S5 是防恒真护栏：先断言早停在本夹具上确实只建 `< 100` 棵树、且预测差 / 标签跨度 > 3%，否则 S1/S2 的通过不构成证据。

#### 四、实测门与退出码

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-r54-boost-round-parity` | **0** | `Ran 6 tests`，`OK`，1.9 s |
| 反例 A / B / C / D | **1** ×4 | 逐条对应上表 |
| `npm run test:docs-truth` + `test:doc-links` + `git diff --check` | **0** | 文档门 |
| `npm run verify`（完整常规门） | **0** | 重试取得（18 881 行日志）；前两次的 74/73 与本条无关，见下 |

✅ **完整 `npm run verify` 已取得 exit `0`（落盘回读，18 881 行日志），且运行前后的 `git status` 快照零差异。**
前两次尝试都没拿到 0，两次都不是测试失败，如实留档：

- 第一次 exit **`74`** = `verify-runner` 的**工作区变动守卫**。运行期间有**另一执行者在同一工作区并行推进 G1**，新增了 `src/renderer/pages/page-process-graph.js`、`src/services/graph-data-overlay-service.ts`、`src/renderer/locales/en.js` 的改动与 `test/v66-g1-graph-uncertainty.js`、`test/v66-g1-ui-uncertainty.js`。日志里 `[verify-runner] before/after` 两份清单的差集就是这些文件，**没有一项属于本条**。
- 第二次 exit **`73`** = `VERIFY_ALREADY_RUNNING`。仓库锁被对方持有（锁文件 `owner=20580`，`startedAt=2026-09-07T13:32:54Z`），**本次根本没有执行**。
- 第三次：等锁释放（13:43:08Z）后立即接跑，取得 exit `0`。

🔴 **纪律点**：`74` 和 `73` 都不是“门红了”，但也都不能当通过。并行开工时完整门必须在**工作区静止 + 拿到仓库锁**的窗口里跑，否则拿到的退出码与本次改动无关。

#### 五、覆盖缺口与顺带发现（如实声明）

- **holdout 回退段实测不可达**：`if target not in metrics:` 那一整段永远进不去——CV 不可用时，前一个 `if target not in metrics and not validation_info['available']:` 分支已经把 `metrics[target]` 填上了。实测四种配置（`n=7`/`n=9` 触发"有效样本 < 10"、`time_rolling` 缺时间字段、`n=120` 正常）**没有任何一种**产出 `validation_mode: 'holdout'`。本条对该段做了同口径修改，但**它不被任何已执行的断言守住**，门里也没有为它写断言——这与 R50 是同一类"整段从未真正执行过"。已另立 **R56**。
- **另立 R55**：实测 200 轮固定训练在低信噪比语料上过拟合（21–49 棵树的折模型每一折 MAE 都更低）。上线模型是否该引入不泄漏的正则化/早停，是独立命题。
- **簇子模型 60 轮不动**：`training.py` 的 K-Means 簇子模型用 `num_boost_round=60`。它不参与 CV 评估、预测期用的是同一份工件，**不存在证据/模型错配**——剔除理由是命题不成立，不是工作量。

#### 六、四轴声明

- 仓库实现/测试：✅（新门 exit 0；四组反例各自 exit 1 且红在预期断言上；文档门 exit 0；完整 `verify` exit 0，运行前后工作区快照零差异）。
- 运行时可达：本条未涉及 Electron 编排与页面旅程，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### G2 · 影响传播点亮与物料流桑基化（2026-09-08，Claude Opus 5 / 高推理强度）

设计与实测底账写在 [`../工艺图谱可视化增强方案.md`](../工艺图谱可视化增强方案.md) §10（视觉契约仍以 §9 为准），
此处只记交付范围、更正、反例收据与边界。

#### 一、三处「方案前提在活动库上不成立」的实测更正

归因先于实现。三条都不是工作量取舍，是命题问题：

| # | 方案原文 | 实测 | 处理 |
|---|---|---|---|
| ① | §3.1「沿路径高亮下游并标注**效应量、滞后与证据来源**」 | 三个锚点各跑一次真实 `rootCausePath`：路径都在（3 条/锚点，12–27 条结构边），但 `causal/statistical/SHAP` **全为 0**，每条 evidence_link 都是 `PHYSICAL_FLOW/STRUCTURAL`，服务端主动返回 `RCA_CAUSAL_EVIDENCE_UNAVAILABLE`；`lag_seconds` 全 `null` 且带 `I4_LAG_POLICY_MISSING` | 路径照画；`claim_level` 成为视觉权重唯一依据，`STRUCTURAL` 一档图例自曝**「物理流向·不是因果」**；滞后显示「滞后不可用（缺 I4 时滞策略）」而**不是 0** |
| ② | §3.2「多对一，同一节点多条 field 级边必须可展开」 | 比预想更严重：`causal_edges` 126 行，**两端都能落图的 0 条、只有一端能落的 126 条**（`child` 是事件标签如 `V65_SYNTHETIC_DEMO:温度偏离`，根本不是 field），122 个 ref 落不了图 | 「未落图」是**全量状态**而非边角；落图普查成为这块唯一看得见的东西。多对一确有其事（18 节点中 8 个挂多个测点，最多 4 个），逐条展开不合并 |
| ③ | §4「把现有的『边宽∝流量』升级为真正的桑基带」 | **活动边 23 条，`linked_flow_field_code` 非空 0 条**——被升级的那个对象不存在，既有 `flow_value == null` 的早退分支从未执行过 | 桑基定尺照做且更严（按量类分尺）；不绑定就不画但**必须说出来**（新增诊断码）；**明确不做**"为了让桑基好看而给边编一个流量" |

#### 二、交付范围

- **零 ML 改动、零迁移、零新 IPC。** 服务端只在既有 `graph:getDataOverlay` 的同一次投影里给
  `edges[]` 补只读字段 `from_node`/`to_node`/`flow_unit`/`flow_dictionary_unit`/`flow_quantity_kind`
  与诊断码 `EDGE_FLOW_FIELD_UNBOUND`。`graph:rootCausePath` **一行未改**，预算沿用渲染层既有的
  `max_depth:4`/`max_paths:24`，**未为"看起来路径多"调大**。
- **传播点亮**：静态高亮 + **静态序号徽标**（X6 node tools，不动节点 markup/坐标/尺寸）。
- **桑基定尺**：按 `(quantity_kind, unit)` **分组各自归一化**——原方案的 `flow_value / maxFlow`
  会把不同量纲放同一把尺子上量，正是 §9.2 禁的那件事。
- **落图普查**：逐条展开、单端可映射**也算未落图**、未落图带原因码成清单。
- i18n 34 条词条同步 `en.js`；`design:lint`、`inline-handler-census`、`i18n:check` 均 exit 0。

#### 三、红线三条的落实方式

- **红线一（不得把统计关联画成已验证因果）**：`claim_level` → 视觉权重表是唯一映射；
  `VALIDATED` 实线最粗，`INFERRED/RELATED/OBSERVED` **一律虚线且更细**，图例当场说明这个区别。
  当前数据全是 `STRUCTURAL`，其文案硬性自曝「不是因果」。门里 S5 断言这套权重关系。
- **红线二（动画必须有静态回退）**：与 G1 同构，**整段零动画**——传播顺序靠静态序号徽标，
  不靠流水灯。门里 S7 对整段硬断言不含 `requestAnimationFrame`/`setInterval`/`setTimeout`/
  `animation:`/`transition:`/`@keyframes`/`.animate(`，并断言序号徽标存在。这是结构性证明，
  比"在 `prefers-reduced-motion` 下再跑一遍"更强。
- **红线三（CSP 禁内联）**：徽标走 tools 的对象化 markup，整段无 `on*` 属性；
  `inline-handler-census` 保持 exit 0。

#### 四、反例逐条实跑（七组，每组单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 桑基跨量类合并成一把尺子 | **1** | S2「不同量类必须落在不同尺子上」 |
| B | 不可定尺的边静默丢弃 | **1** | S3 |
| C | 单端可映射就当作可上图 | **1** | S4 |
| D | 未验证关联改成实线同宽 | **1** | S5「RELATED 必须是虚线」 |
| E | 时滞缺策略时显示 0 | **1** | S6 |
| F | 边投影不带单位 | **1** | S1 |
| G | 未绑定流量的边不上报诊断码 | **1** | S1「必须显式上报，不能静默不画」 |

**S0 是防恒真护栏**（不测实现、测夹具）：先证明夹具里两个量类的流量**数值刻意相同、量类不同**
（质量流 100/50 与热流 100/50），否则 S2 的"分尺"无论实现对错都可能碰巧通过。

渲染层的两个纯函数 `_pgRcaMappingCensus` / `_pgSankeyEdgeScales` 在门里**真执行**
（沿用 `test/v62-i1-ui-overlay.js` 的 `pagePureFunction` 做法），不是正则看一眼。
⚠ 一处工程陷阱：`vm.runInNewContext` 返回的数组来自另一个 realm，`deepStrictEqual` 会因
原型不同一而失败（报「same structure but not reference-equal」）——已改为逐元素字符串比较。

反例还原后删 `tsconfig.tsbuildinfo` 重编并**回读 dist 与渲染层源码**确认补丁消失。

#### 五、实测门与退出码（全部单独落盘后回读，不认后台通知报的码）

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-g2-graph-viz` | **0** | `TC66-GRAPH-VIZ-2 8/8` |
| 反例 A–G | **1** ×7 | 逐条对应上表 |
| `npm run verify`（完整常规门） | **0** | 19 000 行日志；主回归 `通过 1164 / 失败 0 / 跳过 38`，共 `1202`。链内可见 `TC66-GRAPH-VIZ-1 11/11` + `-1-UI 8/8` + `-2 8/8`，复证不是孤儿门 |
| `i18n:check` / `design:lint` / `lint:empty-catch` / `inline-handler-census` / `test:v63-m1-maintainability` | **0** | 渲染层与可维护性五门 |

#### 五之二、完整门顶出的四处红，逐条修掉（没有一处靠放宽门过去）

这四条都是**本轮改动引入或本轮暴露**的，不是环境问题，如实记账：

| # | 红点 | 真因 | 处理 |
|---|---|---|---|
| 1 | `v62-g1-characterization-offline` 报「4 处偏移」 | G2 有意新增的诊断码 `EDGE_FLOW_FIELD_UNBOUND` 插进 `diagnostics[]` 中部，把后续项整体后移——**一次键插入被逐下标比对放大成 4 条**（不是 4 个独立缺陷） | 先核实 `count=2` 是真事实（夹具里 `E_PROD_UP`/`E_PUMP_UP` 两条边确无 `linkedFlowFieldCode`），再按测试自身提示重刷。相对 HEAD 累计 **8 行插入 / 0 删除**（G1 的 4 + G2 的 4），零连带漂移 |
| 2 | G1 的 `TC66-G1-UI-4` 转红 | **G1 自己留的债：该断言守的是实现不是能力**——它钉死了 `_pgClearUncertaintyBadges(); _pgOverlaySnapshotId = null;` 两条语句的相邻文本，G2 往中间插一行传播点亮复位就假红，而行为完全正确 | 改成按 `pgClearDataOverlay` 函数体判定是否**真的调用**了摘徽标；并当场验证鉴别力：摘掉调用 exit `1`、还原 exit `0`，**不是放宽成恒真** |
| 3 | `empty-catch` 增量门 13 → 14 | G2 的 `_pgClearRootCausePathHighlight` 写了一处无说明的 `catch (e) {}` | 补意图注释（清理徽标是幂等操作），顺带把 G1 同类那处也补上；门复跑 77 处、均未超基线 |
| 4 | 可维护性增量门 `fileLines 7574 → 7855` | `page-process-graph.js` 被 G1+G2 撑大 | **不调基线**（「基线不许为过门而调大」），按门指的方向拆：见下节 |

#### 五之三、按可维护性门拆出渲染层模块（函数体一字未改）

新建 `src/renderer/pages/process-graph/uncertainty-propagation.js`（616 行），
承载 G1 的 `_PG_UQ_*` 段与 G2 的 `_PG_RCA_*` / `_pgSankey*` 段。沿用 V6.4 O64-4 对同一页面的
补偿性重构惯例：**全局顶层声明、加载时不渲染**，注册进 `src/renderer/app.js` 的懒加载清单
且**排在主文件之前**（漏登记的表现是「加载叠加后徽标不出现且控制台报未定义」）。

主文件由 **7855 行降到 7248 行**，低于 7574 基线。

⚠ **拆文件会打瘫按路径写死的门**：`TC66-GRAPH-VIZ-1-UI` 与 `TC66-GRAPH-VIZ-2` 的段落断言、
纯函数抽取都是按 `page-process-graph.js` 路径读的。已在**同一轮**把两个门的读取路径改到新模块
并复跑确认（仍是 8/8 与 8/8），没有留给下一次 verify 去发现。

#### 六、接线

新门 `test:v66-g2-graph-viz` 挂在 `verify:body` 内，紧跟 `test:v66-g1-graph-viz`。
已回读 `package.json` 确认引用存在——**不是孤儿门**。

#### 七、剔除范围（给实质理由）

- **不做 3D / 自动布局 / 语义缩放 / 换 X6**：方案 §5 已裁定，不重新论证。
- **不给边编流量**：没有任何回退推断（例如拿节点测点值冒充边流量）。桑基在流量绑定出现的
  那一刻自动生效，不需要再改渲染层。命题是"数据没绑"，不是"渲染做不出来"。
- **不标注效应量与滞后的具体数值**：当前所有链路 `strength` 只有结构置信度、`lag_seconds`
  全为 `null`。有值时表格照常显示（`_pgRootCauseEvidenceLinkHtml` 原样保留），
  没值时说原因，不补 0、不补估计值。
- **不改 `primary_metric_selection` 主指标选取规则**：沿用 §9.6 冻结的四档。

#### 八、四轴声明

- 仓库实现/测试：✅（新门 exit 0；**完整 `npm run verify` 落盘 exit 0**，主回归
  `通过 1164 / 失败 0 / 跳过 38`；七组反例各自 exit 1 且红在预期断言上；完整门顶出的
  四处红已逐条修掉，见五之二/五之三）。
- 运行时可达：**不作声明**。服务端投影与两个纯函数已在真实库/真实 `rootCausePath` 上取证，
  但**未做 Electron 真实页面点击取证**，不宣称页面旅程可完成。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### G1 · 工艺图谱不确定性上图与视觉语义冻结（2026-09-07，Claude Opus 5 / 高推理强度）

**本条最重要的产出是 §9 的冻结契约，不是那几条区间条。** 设计与口径写在
[`../工艺图谱可视化增强方案.md`](../工艺图谱可视化增强方案.md) §9（G2 只读），此处只记
交付范围、实测底账、反例收据与边界。

#### 一、先纠一处方案自身的缺陷：四态在实测数据上不成立

方案 §2.1 冻结的是四态（窄区间 / 宽区间 / OOD / 无预测）。按活动库真实数据投影后，
**有两个必然出现的状态没有位置**，只能被硬塞进"窄区间"——那正是把"不知道"画成
"很有把握"：

| 实测（活动库 `%APPDATA%\工智策\chemical-decision.db`，`user_version=93`） | 四态给不出的 |
|---|---|
| 2225 个权威快照中只有 **35 个**的任务有预测台账行；`ml_prediction_results` **300 行里一条区间都没有**（只有 `field_code`+`predicted_value`） | **有点估计、没有区间** |
| 30 条测点绑定里 **1 条**（`prod_light_hc_distillation`）字典无量程；`precision_abs` **30 条全 NULL** | **有区间、但归一化不成立** |

已扩为**六态**并冻结在 §9.1。这不是加功能，是把两种"不可比"从"很有把握"里拆出来。

#### 二、归一化口径为什么必须是硬规则（实测数字）

活动库四个已绑定预测目标的**原始区间宽度全是 0.04**：

| 字段 | 量程 | 原始宽度 | 归一化 |
|---|---|---:|---:|
| `prod_needle_coke_crystallite_size` | 25–50 nm | 0.04 | **0.16 %** |
| `prod_needle_coke_cte` | 0–2.5 10⁻⁶/℃ | 0.04 | **1.60 %** |
| `prod_needle_coke_sulfur` | 0–1 % | 0.04 | **4.00 %** |
| `prod_needle_coke_true_density` | 2.12–2.18 g/cm³ | 0.04 | **66.67 %** |

同一个数字差 **400 倍**。基准只用 `field_dictionary.safe_range_min/max`；**不用
`precision_abs`**（那是仪表精度不是量程，且 30 条绑定实测全为 NULL）。单位不同一时
先走 `industrialQuantityService` 换算，换不了就失效关闭——与同文件 `compareGolden`
拒绝用异单位 `precision_abs` 除差值是同一条纪律。数据里确有反例：`prod_needle_coke_cte`
的 200 条回录 `actual_unit='mm/m'`，字典单位是 `10⁻⁶/℃`，两者不同量纲。

#### 三、交付范围

- **零 ML 改动、零迁移、零新 IPC。** 不确定性在 `graph-data-overlay-service.ts` 的
  `get()` 内、与观测事实同一次投影里产出，走的是 `graph:getDataOverlay` **同一个
  handler、同一份 `production_batch` 逐实体 ACL**。门里 S10 断言不存在任何带
  `uncertain` 的通道，且 ACL 拒绝时响应里一个 `uncertainty` 字节都没有。
- **预测层是附注层，不是冻结证据。** `ml_prediction_results` 是 `INSERT OR REPLACE`
  的缓存，会被重训覆盖；`prediction_observations` 才被快照 `model_refs[].task_evidence_ids`
  钉住。故台账优先、缓存次之，并逐行输出 `interval_source` 与 `lineage`；缓存晚于快照
  时给 `PREDICTION_AFTER_SNAPSHOT` 自曝。
- **OOD 分两件事投影**：运行级 `ood_status`（本次预测的全部目标）与快照内
  `consumer_refs.evidence_gate.ood` 的**模型资格期 OOD 率**（活动库实测
  `observed_ood_rate=0.02 / max=0.05`）。后者是资格期统计量，界面上写明不是本工况判定。
  未知词一律 `UNKNOWN`，**不默认 `IN_DOMAIN`**。
- **渲染层零动画**（红线二的结构性满足）：区间条、配色、虚线框、叉号、节点标签人语行
  全是静态 SVG 与文本。徽标走 X6 node tools，**不改节点 markup / 坐标 / 尺寸**。
- i18n 43 条词条同步 `en.js`；`design:lint`、`inline-handler-census`、`i18n:check` 均 exit 0。

#### 四、反例逐条实跑（七组，每组单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 归一化摘掉，直接用原始宽度分档 | **1** | S2（三态坍缩成一态） |
| B | 无区间时用 0 宽度冒充窄区间 | **1** | S3 |
| C | 无预测记录时把 OOD 默认成 `IN_DOMAIN` | **1** | S9 |
| D | 把资格期 OOD 率当作本次运行结论 | **1** | S7 |
| E | 让预测缓存反过来覆盖台账 | **1** | **S1**（防恒真护栏先拦下，**不是** S8） |
| E2 | 抹掉钉定/未钉定的区分 | **1** | S8（"未被钉定的台账行必须自曝"） |
| F | 徽标改用 CSS 过渡表达宽度 | **1** | UI-2（红线二） |

⚠ **E 如实记为"红在 S1 而非 S8"**：缓存覆盖台账后 `g1_narrow` 的区间变成 9~10，
三个字段的原始宽度不再相同，护栏先拦下。所以另做 E2 单独把 S8 逼红——否则"S8 有鉴别力"
这句话没有收据。

**S1 是防恒真护栏，不测实现、测夹具**：先证明三个分档字段的**原始区间宽度完全相同、
量程互不相同**，否则 S2 的"三态各归其位"可能靠原始宽度碰巧通过。

反例还原后删 `tsconfig.tsbuildinfo` 重编并**回读 dist** 确认补丁消失
（`width / span` 在、`scope: 'THIS_RUN'` 不在）——`incremental` 会让 tsc 跳过 emit，
不回读就会留下假红。

#### 五、实测门与退出码（全部单独落盘后回读，不认后台通知报的码）

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-g1-graph-viz` | **0** | `TC66-GRAPH-VIZ-1 11/11` + `TC66-GRAPH-VIZ-1-UI 8/8` |
| 反例 A / B / C / D / E / E2 / F | **1** ×7 | 逐条对应上表 |
| `npm run verify`（完整常规门） | **0** | 18 883 行日志；主回归 `通过 1164 / 失败 0 / 跳过 38`，共 `1202`。新门在链内出现 **1 次**（`TC66-GRAPH-VIZ-1 11/11` + `TC66-GRAPH-VIZ-1-UI 8/8`），复证不是孤儿门 |
| `npm run test:v62-g1-characterization`（重刷 golden 后） | **0** | 见下「五之二」 |
| `npm run build` / `tsc` / `i18n:check` / `design:lint` / `inline-handler-census` | **0** | 渲染层四门 |

#### 五之二、顺带撞红的既有 golden（真转红，已归因后重刷）

`test/v62-g1-characterization-offline.js` 的 golden
（`test/fixtures/v62-g1/offline-baseline.golden.json`）冻结了 overlay 投影的一个白名单子集，
其中 **`diagnostics[]` 是全量**。G1 有意新增的 `ML_PREDICTION_RECORD_ABSENT` 因此转红：

```
overlay.diagnostics.3: 实际={"code":"ML_PREDICTION_RECORD_ABSENT","count":1} 期望=undefined
```

**先归因再决定刷不刷**：该夹具的任务确实没有 ML 预测记录，新码陈述的是真事实，
而此前 overlay 对这件事是**沉默**的——属于"有意的语义纠正"，按该测试自身提示
（`V62_G1_UPDATE_GOLDEN=1`）重刷。刷新后 `git diff` 为 **4 insertions / 0 deletions**，
只多这一个 code，**零连带漂移**；该 golden 的 `metric_slots` 白名单不含 `uncertainty`，
故 G1 新增的槽位字段不进这份基线（它由 G1 自己的门覆盖）。

#### 五之三、本轮踩到的三个「不是测试红」的退出码（记账，免得下次误判成回归）

| 码 | 真因 | 正确做法 |
|---|---|---|
| **73** `VERIFY_ALREADY_RUNNING` | 用 `nohup … &` 起 verify：wrapper 立刻退 0、runner 变孤儿继续持仓库锁，下一次必吃 73 | 不要 `nohup &`；锁在 `%TEMP%\cognig-verify-locks\<hash>.lock` |
| **74** `VERIFY_SOURCE_POLLUTION` | 把日志与退出码文件写进了**仓库根目录**，verify 前后 `git status` 不一致 | 日志与退出码一律落在仓库外 |
| **2**（`tsconfig.json(18,25): error TS5107`） | **解析到了错的 tsc**：本机装有全局 TypeScript **6.0.3**，仓库锁 **5.9.3**；TS6 把 `moduleResolution:"node"` 的弃用变成硬错。`npm run …` 会把 `node_modules/.bin` 前置到 PATH，**直接 `node scripts/verify-runner.js` 没有这个前置** | verify 一律用 `npm run verify` 起；Windows/Node 24 上 `spawnSync('npm.cmd',…)` 返回 `status:null`，须 `spawnSync('npm run verify',{shell:true})` |

三者都与 G1 的改动无关，**不得记为回归**；三次都是先看 stderr 末行的码名才定的性，没有去改没坏的代码。

#### 六、接线

新门 `test:v66-g1-graph-viz` 挂在 `verify:body` 内，紧跟既有 `test:v62-i1-overlay`
（同属图谱叠加链）。已回读 `package.json` 确认 `verify:body` 真的引用了它——
**不是孤儿门**（记忆：审计清单·门必须接进链；判"在不在链里"要从 `verify:body` 展开，
从 `verify` 展开会给全假阴性）。

#### 七、剔除范围（给实质理由，不给工作量理由）

- **不做 3D / 自动布局 / 语义缩放 / 换 X6**：方案 §5 已裁定，本轮不重新论证。
- **不动 G2 的方向②③**：影响传播点亮与桑基化是 G2 的范围，G1 只冻结它们要遵守的
  视觉契约（§9.5 静态形态、§9.6 field→node 展开规则、§9.7 复用清单）。
- **不做区间覆盖率的对外叙述**：加权 conformal 未落地（R53），当前 `mae/r2` 与
  conformal 分位数都只对**历史混合分布**成立。契约里明写"窄/宽只是视觉分档，
  不是覆盖率保证"，界面文案同步。这是命题不成立，不是工作量切割。
- **不改 `primary_metric_selection` 的主指标选取规则**：沿用既有四档，G2 也不得另立。

#### 八、四轴声明

- 仓库实现/测试：✅（新门 exit 0；**完整 `npm run verify` 落盘 exit 0**，主回归
  `通过 1164 / 失败 0 / 跳过 38`；七组反例各自 exit 1 且红在预期断言上；E 的红点与
  预期不同已如实改记并补 E2）。
- 运行时可达：**不作声明**。本条已在活动库副本上跑通真实投影（`nc-s01` 四个测点得到
  `INTERVAL_NARROW` ×1 / `POINT_ESTIMATE_ONLY` ×3，其余 26 个槽位 `NO_PREDICTION`），
  但**未做 Electron 真实页面点击取证**，不宣称页面旅程可完成。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R51 · CV/OOF 折与最终模型不吃同一份样本权重（2026-09-07，Claude Opus 5 / 高推理强度）

**归因先于修复。** 本条所有数字都来自本机实测，且复刻步骤自带忠实性自检。

#### 一、可复现红态收据

夹具是**两段制程**语料：200 条，其中 100 条记录于 500 天前、服从 `y = 0.60c + 0.15a − 0.02b + 12`，另 100 条记录于当日、服从 `y = 0.60c − 0.35a + 0.06b + 12`。时间衰减把老样本压到 `0.1458`、新样本 `1.0`，于是"带权"与"不带权"必然是两个不同的估计器——这是让缺陷显形的必要条件，不是为了放大差异。

**① 谁带权、谁不带权（spy 住 `xgb.train` 逐次记录）**

| | 调用次数 | 行数 | 带权？ |
|---|---:|---:|---|
| CV 折主模型 | 5 | 160 | **否** |
| CV 折 q10/q90（CQR 的 OOF 来源） | 10 | 160 | **否** |
| 全量主模型 | 1 | 200 | 是 |
| 全量 q10/q90 | 2 | 200 | 是 |

一次训练 18 次 `xgb.train`，**只有 3 次带权**。RF / LightGBM 更彻底——**连最终全量模型都不带权**，时间衰减对这两个算法完全是摆设。超参搜索 `_search_xgb_hyperparams` 同样不带权。

**② 身份差有多大（用捕获到的原始 X/y/权重原样重训，参数与轮数一致）**

| 折 | 带权 vs 不带权 验证折预测平均差 | 最大差 | 该折标签跨度 |
|---:|---:|---:|---:|
| 0 | 11.17 | 26.27 | 54.36 |
| 1 | 9.41 | 20.75 | 53.91 |
| 2 | 9.46 | **40.74** | 50.18 |
| 3 | 8.39 | 18.72 | 55.94 |
| 4 | 8.41 | 17.53 | 55.42 |

**平均差是标签跨度的 16%–21%。** 这不是数值噪声，是两个不同的模型。

**③ 复刻忠实性自检（这一步不做，上面的差值不作数）**：不带权复刻算出的 CV `MAE = 17.04614807`、`R² = -0.11073028`，与引擎当时公布的 `17.0461 / -0.1107` 逐位一致——说明复刻的确是引擎那条路径。

**④ 修复后的交叉验证**：引擎公布值变为 `MAE 17.8157 / R² -0.3335`，与复刻的"带权"预测值 `17.815669727 / -0.333515361` 逐位一致；spy 复测 **18/18 调用全部带权**。

> ⚠ **不要把这条读成"加权更准"**：本夹具是刻意构造的两段制程，用无权评分去量一个偏向新制程的模型，`R²` 当然更差。本条证明的是**公布的数描述的不是上线的那个模型**，不是哪个模型更好。

#### 二、根因

`_train_worker` 里只有最终全量 XGBoost 模型（`training.py:1843` 一带的 `dtrain_all`）与 K-Means 簇子模型取了 `weight=`；CV 折（`xgb.DMatrix(X_t[tr_idx], label=y_t[tr_idx])`）、holdout 回退、超参搜索一律没取。于是 `metrics.mae/r2`、OOF 残差、Conformal/CQR 区间、H5 自适应裕度、ADWIN 误差漂移与模型卡证据**全部由未加权估计器产生**，上线预测用的是加权估计器。

这与 R47 是同一处代码的两个面：R47 归因时"未加权工件四轮逐位不变、加权 booster 每轮都变"的那个对照组，正是本缺陷的直接显影。

#### 三、修法与口径

在目标循环开头取一次 `_w_all` / `_w_fit`，折内、holdout、超参搜索、全量四处共用同一份：

- **XGBoost**：折内 `DMatrix(..., weight=_wslice(tr_idx))`、holdout `weight=_w_head`、搜索新增 `sample_weight=` 形参、全量沿用。
- **RandomForest / LightGBM**：折内、holdout、**全量**一律补 `sample_weight=`（此前三处都没有）。
- **PLS / GaussianProcess**：sklearn 没有 `sample_weight` 形参。它们折内与全量**两边都不加权**，因此不产生证据/模型错配；但"用户被告知权重生效、实际没生效"这条必须堵——现在写入结构化声明 `metrics[target].sample_weighting = {fit_weighted:false, reason:'ALGORITHM_DOES_NOT_SUPPORT_SAMPLE_WEIGHT'}` 并在权重非均匀时打印告警，**不静默丢弃**。

**明确划定的口径**：只对**拟合**加权；**评分与 conformal 分位数不加权**（`metric_weighted:false`）。理由是实质性的，不是工作量——加权 conformal 是另一套统计方法、有独立的覆盖率论证，在这里顺手实现等于伪造一个我们证明不了的保证。该命题已另立 **R53**。

#### 四、反例逐条实跑（五组，每组单独落盘退出码后回读）

| 反例 | 回退内容 | 落盘退出码 | 实际转红项 |
|---|---|---:|---|
| A | 折内 `DMatrix` 去掉 `weight=` | **1** | S1 + S2 |
| B | RF 折内与全量去掉 `sample_weight=` | **1** | S4 |
| C | `_search_xgb_hyperparams` 去掉 `sample_weight` | **1** | S7 |
| D | 删掉 `metrics.sample_weighting` 声明 | **1** | S5（S3/S4 同时 ERROR——它们也读这个声明） |
| E | 把验证折也加权（偷改评分口径） | **1** | S3 |

🔴 **中途发现并修掉的一个恒真断言**：第一轮反例 A 下 **S2 是绿的**——折内完全没有权重时，`values` 是空集，而空集天然是任何集合的子集。已在 S2 前加"折内调用必须真的带满行权重"这一句，复跑反例 A 确认 S1 与 S2 **同时转红**。判据用的是记忆里那条：*"回退修复后这条还绿吗"*，而不是"总数变了没有"。

**S6 是防恒真护栏**（不测实现、测夹具）：先证明本夹具的权重真的能改变估计器（验证折预测差 / 标签跨度 > 5%），否则 S1/S2 通过什么也说明不了。

#### 五、实测门与退出码（全部单独落盘后回读，不认后台通知报的码）

| 命令 | 落盘退出码 | 说明 |
|---|---:|---|
| `npm run test:v66-r51-fit-weight-parity` | **0** | `Ran 8 tests`，`OK (skipped=1)`，3.9 s |
| 反例 A / B / C / D / E | **1** ×5 | 逐条对应上表 |
| `npm run verify`（完整常规门） | **0** | 18 750 行日志，`verify-runner` 取仓库锁全程跑完 |
| `test:v65-s7-s10-capability` + `s12-delivery` + `r33` + `r45` + `r46` + `v66-r47` + `v66-r51` 串跑 | **0** | 全部 GREEN；R47 门在本次改动后仍 GREEN |
| `npm run test:docs-truth` + `test:doc-links` + `git diff --check` | **0** | 文档门 |

⚠ **`test:v65-heavy` 整链仍未取得 exit 0**，红在 R52 登记的两处既存缺陷（语料 `trust_score` 798<800、r41 依赖未拉起的在线 ML 侧车）上，与本条无关；本条不宣称夜链通过。

#### 六、覆盖缺口（如实声明，不当作已覆盖）

**LightGBM 分支的加权没有被任何已执行的断言守住**：`ml/requirements.txt` 第 29 行把 `lightgbm` 注释掉了，属惰性导入的可选依赖，本机未安装，引擎会**静默降级为 XGBoost**。门里 S4b 因此走 `@unittest.skipUnless` **显式 skip**（跑出来是 `OK (skipped=1)`，skip 理由完整打印），而不是拿 XGBoost 的结果冒充 LightGBM 的覆盖——那正是 R50 那类"整段从未真正执行过"的做法。代码改动本身已落地，装上 lightgbm 后 S4b 自动生效。

#### 七、剔除范围与顺带发现

- **不动分布类工件**：K-Means、IsolationForest、MSPC、应用域、批次对照模型仍不加权。它们描述的是训练分布，且预测期用的是同一份工件，**不存在证据/模型错配**——剔除理由是命题不成立，不是工作量。
- **另立 R53**：评分与 conformal 分位数是否该随权重（本条明确划在范围外的那一半）。
- **另立 R54**：CV 折早停（`early_stopping_rounds=20/15`）与全量模型固定 200 轮不早停，是与本条同型的**第二条估计器身份缝**，且早停轮数由验证折决定、同一批验证折残差又被当作 conformal 校准集（轻度泄漏）。**本轮未度量，故不写结论。**

#### 八、四轴声明

- 仓库实现/测试：✅（新门 exit 0；五组反例各自 exit 1 且红在预期断言上；一个恒真断言已当场发现并修掉）。
- 运行时可达：本条未涉及 Electron 编排与页面旅程，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R47 · H5 自适应校准路径不可复现（2026-09-07，Claude Opus 5 / 高推理强度）

**归因先于修复。** 下面每一条都是本轮在本机实测取得的，不是从 V6.5 记录推断的。

#### 一、可复现红态收据

隔离探针（临时 `ML_MODEL_DIR`，直接驱动 `TrainingEngine` + `PredictionEngine`，不经 HTTP）：同一份 120 条确定性样本、同一 schema、同进程连训四轮，**每轮间隔 30 秒**。

| 轮次 | `_sample_weight` | 主模型 `save_raw` 哈希（前 16 位） |
|---|---|---|
| #0 | `0.865991` | `800c5c81643c1a2e` |
| #1 | `0.865990` | `572de9109f90a142` |
| #2 | `0.865988` | `05935ccfbbe8e8bc` |
| #3 | `0.865987` | `4cbbe75c159f413e` |

四轮两两相差 12–13 个字段，逐条是：`_sample_weight`（3 列）、主模型/q10/q90 三个 booster 哈希、`q10`/`q90`/`conf_lo`/`conf_hi`、`aleatoric_uncertainty`、`confidence_score`、`trust_score`。

**关键的另一半（这才是把根因夹死的那一半）**：同一批快照里，**不吃样本权重**的工件四轮**逐位不变**——`train_metrics`（CV-MAE/R²）、`calibration_residuals`、`cqr_calibration`、`interval_calibration`、`conformal_method`、`feature_medians` 全部相同。

对照组：另一次同进程连训三轮、**轮间隔约 3 秒**，三轮之间 **0 字段不同**（含三个 booster 哈希）。跨进程另跑两次（相隔 3 秒但跨越量化边界），差 10 个字段。

#### 二、根因

`training.py` 的 `_pool_to_dataframe` 计算时间衰减采纳权重：

```
decay = exp(-λ·(datetime.now() - _recorded_at))     λ = ln2/180d
_sample_weight = round(base_w · decay, 6)
```

基准是**墙上时钟**。`round(…, 6)` 的量化步长在本夹具的样本年龄下约合 **26 秒**——同一份**未发生任何变化**的数据池，每过约 26 秒重训就整体挪一格权重，于是得到一个不同的模型。之后 q10/q90、区间、`aleatoric`、`trust_score` 以及被它们带走的 `reverse_infer` 整个解全部跟着变。这就是 V6.5 记的"三轮两两相差 28/29 个字段、全部集中在预测期及其下游"。

**为什么这个基准根本不该存在**：衰减的业务语义只由样本之间的相对新旧决定——`exp(-λd_i)/exp(-λd_j) = exp(-λ(d_i-d_j))`，基准时刻只是给所有权重乘一个公共常数。它对加权最小二乘是恒等变换；之所以仍能改变模型，是因为 XGBoost 的 `reg_lambda` 与 `min_child_weight` 是绝对量（叶值 `= -G/(H+λ)`）。也就是说：这个尺度**既没有业务含义、又足以让模型不可复现**。

**修正 V6.5 R47 记录里的一条线索**：当时写"差异起点是 `q10/q90` 本身……来自分位数 booster 与 GP 回退分支，仍需隔离"。实测结论是：起点不在分位数模型的算法里，而在**喂给它们的样本权重**——q10/q90 与主模型共用同一份 `dtrain_all`（`training.py:1802`），三者一起变、一起不变。GP 回退分支在本路径上未参与。

#### 三、修法

新增模块级纯函数 `compute_time_decay_factors()`：基准改为**池内最新样本**，全程不读时钟。半衰期 180 天不变；样本间相对权重逐位不变（S3 实测 1.0 / 0.5 / 0.25）；缺失与不可解析时间戳仍按"最新"取 1.0，与原实现同口径。

#### 四、反例逐条实跑（两组，均单独落盘退出码后回读）

**反例 A —— 把基准退回 `datetime.now()`**：门 exit **`1`**，`Ran 6 tests … FAILED (failures=5)`。转红的是 S2/S3/S4/S5/S6。

- **S1 保持绿，如实标注**：S1 只断"同一入参连算两次结果一致"，退回时钟基准后两次调用相隔微秒、浮点仍相同，**这条抓不住本 bug**。有鉴别力的是 S2（时间戳整体平移后因子必须逐位不变——平移全体时间戳与拨动 `now` 数学等价）和 S5（端到端两次训练之间平移 +5 天，三个 booster 哈希必须逐位相同）。
- S6 在反例 A 下红在**前置条件**（`set(flat_factors) == {1.0}`）而不是它的护栏断言，所以另做了反例 B。

**反例 B —— 保留修复，但把 `training.py:1802` 的 `weight=_w_all` 摘掉**：门 exit **`1`**，`FAILED (failures=1)`，**只有 S6 转红**，且红在护栏断言本身（两个新旧分布完全不同的池训出同一个哈希 `b91f6b3e…`）。S2/S5 全绿——**证明"靠删掉加权换取确定性"这条捷径 S2/S5 拦不住，必须有 S6**。

**绿态**：恢复后 `npm run test:v66-r47-uq-determinism` exit **`0`**（6/6，5.2 s）。

#### 五、实测门与退出码（全部单独落盘后回读，不认后台通知报的码）

| 命令 | 落盘退出码 | 说明 |
|---|---|---|
| `npm run test:v66-r47-uq-determinism`（修复后） | **0** | 6/6，5.2 s |
| 同上（反例 A：基准退回 `datetime.now()`） | **1** | `FAILED (failures=5)`，S2/S3/S4/S5/S6 转红 |
| 同上（反例 B：摘掉 `weight=_w_all`） | **1** | `FAILED (failures=1)`，**只有 S6** 转红且红在护栏断言 |
| `npm run verify`（完整常规门） | **0** | 18 750 行日志，`verify-runner` 取仓库锁全程跑完 |
| `npm run test:v65-r45-uncertainty-bounds` | **0** | GREEN |
| `npm run test:v65-r46-adaptive-uq` | **0** | GREEN |
| `npm run test:v65-s7-s10-capability` / `test:v65-s12-delivery` / `test:v65-r33-ml-artifact-window` | **0** | 均 GREEN（r33 39/39） |
| `npm run test:v65-heavy`（整链） | **1** | **未通过，如实记录**——红在两处**既存**缺陷上，见下 |

⚠ **`test:v65-heavy` 整链没有取得 exit 0，本条不宣称夜链通过。** 两处红都已用 `git stash` 把 `ml/engines/training.py` 退回 HEAD 后单独复跑复现（`test:v65-s3-s5-corpus` 基线 exit `1`、同样报 `798`；`test:v65-r41-evidence-mv` 基线 exit `1`、同样报 `ERR_CONNECTION_REFUSED`），**与本条修改无关**，已另立 **R52**。Electron 侧的两次基线复跑按纪律用 `node -e` 里的 `spawnSync(require('electron'), …)` 执行并把 `r.status` 单独写盘。

#### 六、接线

新门 `test:v66-r47-uq-determinism` 挂 `test:v65-heavy`（需 `ml/.venv`）→ `verify:nightly`，与 R45/R46 同一惯例，**不进常规 `verify`**。已回读 `package.json` 确认 `test:v65-heavy` 引用了它、`verify:nightly` 引用了 `test:v65-heavy`。

#### 七、剔除范围与顺带发现

- **不动推理链**：已复核 V6.5 的实测结论仍成立——不确定性只在训练环节。本轮未改 `predict.py` 任何一行。
- **不刷 G1 golden**：R39 仍 🔄，重标定归 R39，本条只解除它的前置阻断。
- **顺带发现已另立 R51，不并入本条**：CV 折（`:1683`）与 holdout 回退（`:1763`）**不传** `weight`，最终全量模型（`:1802`）与簇子模型（`:1511`）**传**。于是 `metrics.mae/r2`、OOF 残差、Conformal/CQR 区间、H5 自适应校准、模型卡证据描述的都是一个**未加权模型**，上线预测的却是**加权模型**。这是"证据链与被评估对象不是同一个模型"的独立命题，与可复现性无关（正是它让上表右半列四轮不变，成了本次归因的对照组）；改它会改变全部 CV 指标与区间语义，必须单独立项取证，不能塞进 R47 顺手做掉。

#### 八、四轴声明

- 仓库实现/测试：✅（新门 exit 0，两组反例各自 exit 1 且红在预期断言上）。
- 运行时可达：本条未涉及 Electron 编排与页面旅程，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

### R58 · `ml/tests/` 孤儿目录普查与接链（2026-09-08，Claude Sonnet 5 / 中等推理强度）

文件所有权：`ml/tests/test_v55_validation.py`、`ml/tests/test_v60_b1c_cqr.py`、
`ml/tests/test_v60_similar_batches.py`、`package.json`、`docs/V6.6/list.md`。

#### 一、普查结果（8 个文件，逐个用 `.\ml\.venv\Scripts\python.exe` 直跑）

| 文件 | 修复前 | 根因 |
|---|---|---|
| `test_v55_validation.py` | exit **1** | 与登记一致：`validation_group_field='batch_code'`，而 `training.py:3342` 已收紧为 `group_batch` 必须用真实 `_production_batch_id` |
| `test_v60_b1c_cqr.py` | exit **1** | **同一根因的第二处实例**（登记时未发现）：`test_training_persists_regime_cqr_evidence` 同样写了 `validation_group_field='batch_code'` |
| `test_v60_similar_batches.py` | exit **1** | **不同根因**：`ModuleNotFoundError: No module named 'engines'`——该文件既无其余 7 个文件都有的 `_ML_ROOT` sys.path 补回，也没有 `if __name__=='__main__':` 入口；本机 venv 未装 `pytest`，故也无法按 pytest 风格跑 |
| `test_v55_trust_score.py` / `test_gpbo_sense.py` / `test_v60_k4_model_card.py` / `test_v60_l1_applicability_domain.py` / `test_c2b_constrained_bo.py` | exit **0** | 无缺陷 |

`package.json`、`scripts/` 全仓库复核确认零引用 `ml/tests`（唯一相关字符串在 `test/v55-algorithm-contract.js` 的注释里，说明"Python 行为测试由 ml/tests 承担"但从未真正接线）。

#### 二、二选一裁定：8 个文件全部判 **A 接进链**，理由逐条

三处红全部对应仍在生产路径上的活能力，不是过期废弃功能：`group_batch` 分组校验是 R51/R53/R54/R55 那条 ML 校准证据链的一部分；`engines.similar_batches.find_similar_batches` 被 `ml/server.py` 的 `/similar_batches` 端点与 `src/services/ml-bridge-service.ts:415` 真实调用。判 B（退役删除）没有依据——不存在"这条能力已经不存在了"这个事实。故不裁 B，8 个文件全部修复/补线后接进 `test:v65-heavy`。

#### 三、修复

1. `test_v55_validation.py`、`test_v60_b1c_cqr.py`：`validation_group_field` 由 `'batch_code'` 改为 `'_production_batch_id'`，`_data_pool` 夹具字典的键同步由 `'batch_code'` 改名为 `'_production_batch_id'`（`training.py:1798` 按 `validation_group_field` 的字面值去 `df.columns` 取列，两处必须一致）。
2. `test_v60_similar_batches.py`：补上与其余 7 个文件一致的 `_ML_ROOT` sys.path 插入，并补 `if __name__=='__main__':` 入口调用四个 `test_*` 函数——该文件此前是唯一一个既无法直跑也无法被 pytest 跑（venv 未装 pytest）的文件，结构性地从未被任何方式执行过。

#### 四、接链

新增 `package.json` 脚本 `test:v66-r58-ml-tests-orphan`，用 `.\ml\.venv\Scripts\python.exe` 依次直跑 8 个文件（`&&` 链式，任一非 0 即整体非 0），并挂到 `test:v65-heavy` 末尾（`test:v65-heavy` 已在 `verify:nightly` 内，同 R47/R51/R53/R54/R55/R56/R57 的接线方式一致）。

#### 五、反例双向收据（`git stash` 退回三处修复前的字节，非改断言模拟）

- **回退态**：`git stash push -- ml/tests/test_v55_validation.py ml/tests/test_v60_b1c_cqr.py ml/tests/test_v60_similar_batches.py` 后，`npm run test:v66-r58-ml-tests-orphan` 实测 **exit 1**（落盘后回读）。
- **恢复态**：`git stash pop` 还原三个文件字节后，同一命令实测 **exit 0**。
- 8 个文件各自单独直跑（`.\ml\.venv\Scripts\python.exe ml\tests\test_*.py`）在恢复态下逐一 exit 0，退出码单独落盘后回读，非后台任务通知的复合命令码。

**范围外说明**：`git stash pop` 复原后发现 `test/v62-g1-characterization-online.js`（33 行新增）与 `test/v65-s2-seed-entry.js`（8 行）在本轮操作期间被其他执行者/会话并发修改——这两处不是本任务改动，未触碰、未回退，按共同契约"保留其他执行者的工作区改动"原样留存。

#### 六、验证分级与实测

本条只改测试夹具与 `package.json` 脚本挂载，不涉及数据库、鉴权、IPC 契约或跨模块运行时行为，按共同契约第五条属 **C 局部逻辑**：`npm run build` 实测 exit **0**；新增门 `test:v66-r58-ml-tests-orphan` 实测 exit **0**；`node -e "require('./package.json')"` 确认 JSON 合法且 `test:v65-heavy` 字符串确已包含新门。本条未复跑完整 `npm run verify`。

#### 七、四轴声明

- 仓库实现/测试：✅（8 个文件全部 exit 0 并接进 `test:v65-heavy` → `verify:nightly`；两处根因各自有独立反例收据）。
- 运行时可达：本条为纯 Python 侧单元测试与 npm 脚本接线，不涉及 Electron 编排，**不作声明**。
- 现场验收：`NO_FIELD_CONCLUSION`，原样继承。
- 发布批准：No-Go，原样继承。

---

## 5. 维护规则

- 本文件只登记任务、状态与完成记录。事实底账与设计写进对应方案文件，不在此复制。
- 动态版本、端口、迁移 head、测试计数只更新 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)。
- 切线或归档时同步 [`../../CLAUDE.md`](../../CLAUDE.md)、[`../../AGENTS.md`](../../AGENTS.md) 与 `current-baseline:active-status` 机器标记，然后跑 `npm run test:docs-truth`。
