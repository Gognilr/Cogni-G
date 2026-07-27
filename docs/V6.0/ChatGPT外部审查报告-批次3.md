# ChatGPT 外部源码审查报告（批次 3：文件适配器 / 导入回执 / 数据工厂）

> 审查日期：2026-07-27  
> 审查方式：只读；覆盖提示词指定 16 个文件，并做不写盘的安全探针。  
> 行数口径：按物理源码行（含空行）统计；提示词登记与当前源码一致，共 3290 行。

## 总体判断

适配器完成了扩展名分派、SHA-256 和结构校验，但文件大小/真实路径没有边界，空有效载荷会得到质量分 1，部分数值和非法日期会被静默纠正。数据工厂另有可越界递归删除的 P0；TruthLedger 目前是同源摘要，不能单独充当独立正确性 oracle。

## 发现清单

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件 | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|
| B3-01 | P0 | `src/tools/data-factory/generate.ts:175-182,255-259` | `dataset_id` 未限制为单个安全目录名，却直接参与递归强制删除目标计算；`../`、`.` 或绝对路径可使 `rmSync` 删除 `outDir` 外目录。 | 运行 `df:gen` 加载含恶意/误写 `dataset_id` 的场景，且非 `dryRun`。 | `validateScenario` 只检查非空字符串；随后 `path.resolve(opts.outDir, scenario.dataset_id)`，再 `fs.rmSync(outPath,{recursive:true,force:true})`。只读探针证实 `dataset_id='../escape-target'` 可通过校验，`path.resolve('E:/safe-output-root', id)` 得到 `E:\escape-target`。 | `dataset_id` 仅允许如 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`，显式拒绝 `.`/`..`、分隔符、盘符、UNC/设备路径；删除前用 `path.relative` 证明目标是输出根的直接子目录且不等于根。先写临时目录，成功后原子替换。 |
| B3-02 | P1 | `src/services/file-adapters/shared.ts:65-71`；`csv-adapter.ts:37-48`；`excel-adapter.ts:42-59`；`json-adapter.ts:40-55` | 所有适配器先把整个文件读入内存，Excel/JSON 再全量解析，`maxRows` 仅在解析完成后切片；不存在文件字节、压缩展开、行宽/列数上限。 | renderer 传入超大文件、压缩比极高的 XLSX，或巨型 JSON/CSV。 | 唯一读取入口仅 `existsSync + readFileSync`；CSV 先整包 `toString().split`；Excel 先 `XLSX.read` 和全表 `sheet_to_json`；JSON 先 `JSON.parse`/`toAoa`，之后才执行 `slice(0,maxRows)`。 | 读取前 `lstat/realpath`，限定普通文件和字节数；CSV 改流式解析并限制行/列/单元格；XLSX 限压缩后体积、sheet 范围和单元格数；JSON 使用流式/受限解析或在解析前严控字节。`maxRows` 必须成为资源边界而非结果切片。 |
| B3-03 | P1 | `src/services/file-adapters/shared.ts:232-245`；`lims-adapter.ts:328-344` | “无任何有效读数”被定义为映射覆盖率 1；若数据行只有时间戳和空测点，`badRows=0`，最终 `qualityScore=1`，产生导入质量假绿。 | 表中有一行以上时间戳，但所有测点为空/被静默跳过；或直接对零读数映射结果计分。 | `totalReadings===0 ? 1`，`dataRowCount>0 && badRows=0` 又令 `rowValidity=1`。安全探针实际返回 `{qualityScore:1,mappingCoverage:1,rowValidity:1,totalReadings:0}`。LIMS 采用相同的空集合=1 口径。 | 零有效读数应返回 `qualityScore:null`/`UNASSESSABLE` 并阻断正式导入，不能解释为 100%；将空单元格数量纳入 completeness，区分“无须映射”和“没有数据”。补全空列、全空值、仅表头测试。 |
| B3-04 | P1 | `src/services/file-adapters/shared.ts:186-205`；`lims-adapter.ts:254-293`；`mes-erp-adapter.ts:67-76` | 使用 `parseFloat` 后只判断 `NaN`，会把带尾随垃圾的字符串当成合法数值，静默篡改外来事实。 | 单元格为 `12abc`、`1.2 kg`、`3,500` 等未规范格式。 | 安全探针证实 `12abc` 被映射为数值 `12`；通用、LIMS、MES/ERP 三条路径均采用相同模式。 | 仍按工程规则使用 `parseFloat`，但先以严格数值词法正则验证完整字符串（或解析后验证消费了全部字符）；千分位/单位必须走显式、可审计的规范化规则，未知格式进入坏行而非截断。 |
| B3-05 | P1 | `src/services/file-adapters/shared.ts:24-40` | 时间戳交给 JavaScript `Date` 宽松解析，非法日历日期会自动滚到下一月，歧义日期依赖机器区域设置；再以本地时区格式化，跨机器不确定。 | 文件包含 `2026-02-30`、`01/02/2026` 或无时区 ISO。 | 探针证实 `2026-02-30 10:00:00` 被归一为 `2026-03-02T10:00:00`，而非拒绝；`01/02/2026` 在当前主机解释为 1 月 2 日。 | 仅接受明确列出的格式并逐字段校验真实日历日期；要求来源时区或使用工厂日历时区，不使用宿主机默认时区；把原文、解析格式、时区一并写入回执/血缘。 |
| B3-06 | P1 | `src/tools/data-factory/pipeline.ts:267-285,323-334`；`generate.ts:199-243`；`emitters.ts:42-54,77-185` | TruthLedger 与待验收文件同源于同一个 `PipelineResult`；守恒残差由生成器先强制闭合为零，ledger 再原样汇总。它能描述生成意图，但不是独立 oracle，现有“ledger 残差为 0”不能发现 emitter、单位映射或同源公式错误。 | 测试直接断言 `result.ledger.mass_balance`，或用同一 pipeline 的 `expected_signature` 证明下游正确。 | closing 流股直接取 `M_in - nonClosingMassSum`；`balance_residual` 随后计算。`buildLedger` 读取同一 `r.streams/r.balance_residual`，emitters 也读取同一对象。数据集 SHA 只证明字节稳定，不证明物理正确。 | 保留 ledger 作为生成意图账，但为验收增加独立 oracle：从落盘 CSV/XLSX 经产品正式导入路径重读，独立按维度/单位重算守恒、血缘和经济值；期望值由场景常量或手算 fixture 给出，不能调用生产公式。当前 H1 服务与数据工厂无直接 import 是正确隔离，应继续保持。 |
| B3-07 | P2 | `src/services/file-adapters/shared.ts:43-63`；`csv-adapter.ts:42-48` | CSV 解析器按物理行先切分，明确不支持双引号内换行；带多行备注的合法 CSV 会错位，可能将下一物理行误作新记录。 | 外部 CSV 的备注/说明字段包含 CR/LF 且按 RFC 风格加双引号。 | `text.split(/\r\n|\n|\r/)` 先破坏跨行字段，`parseCsvLine` 无法恢复。 | 使用成熟流式 CSV 状态机/库，支持引号跨行、转义和字段长度上限；若产品明确不支持，必须在遇到未闭合引号时阻断，不得继续错位解析。 |

## 待核实假设

1. 数据工厂是仓内工具而非产品包，但其 CLI 会实际递归删除目录；本地工具仍必须防误删，因此 B3-01 仍判 P0。
2. 目前数据工厂的 H1 测试是“测试搭桥、服务层不 import 工厂”，隔离方向正确；B3-06 针对 ledger 被当作独立正确性证据的范围，不否定合成数据本身的价值。
3. JSON 对象键虽可包含 `__proto__`/`constructor`，当前 `toAoa` 使用 `Object.keys`、数组和 `Map`，未见对象合并/原型赋值，未确认存在 prototype pollution；建议仍在共享受限 JSON 守卫中拒绝危险键。
4. `historian_import_batches.file_sha256` 的数据库 UNIQUE 能阻断重复回执，但异常目前可能以 SQLite 原始约束错误上抛；是否需要稳定 `DUPLICATE_IMPORT` 错误码由现有上层调用契约决定。

## 安全探针结果

探针只调用纯校验/路径计算/映射函数，没有执行 `generate()` 的删除分支：

```text
unsafe_dataset_id_accepted = true
resolved_delete_target = E:\escape-target
empty_payload_quality = qualityScore 1, totalReadings 0
partial_numeric "12abc" = 12
invalid_date "2026-02-30 10:00:00" = 2026-03-02T10:00:00
```

## 实际读取文件与行数

当前源码 16/16，合计 3290 行：

| 文件 | 行数 |
|---|---:|
| `src/tools/data-factory/pipeline.ts` | 616 |
| `src/services/file-adapters/lims-adapter.ts` | 392 |
| `src/tools/data-factory/model.ts` | 361 |
| `src/tools/data-factory/generate.ts` | 329 |
| `src/services/import-receipt-service.ts` | 300 |
| `src/services/file-adapters/shared.ts` | 260 |
| `src/tools/data-factory/emitters.ts` | 204 |
| `src/services/file-adapters/json-adapter.ts` | 162 |
| `src/services/file-adapters/types.ts` | 139 |
| `src/services/file-adapters/excel-adapter.ts` | 127 |
| `src/services/file-adapters/csv-adapter.ts` | 87 |
| `src/services/file-adapters/mes-erp-adapter.ts` | 86 |
| `src/services/file-adapters/index.ts` | 77 |
| `src/tools/data-factory/prng.ts` | 73 |
| `src/tools/data-factory/cli.ts` | 49 |
| `src/tools/data-factory/registry.ts` | 28 |

补充追踪：批次 2 的 LIMS/MES IPC 文件入口、`historian-import-service.ts` 调用回执/血缘的相关方法，以及数据工厂/质量门相关测试使用点。

## 未覆盖

1. 未投喂真实 XLSX zip bomb、设备路径、UNC、符号链接或超大 JSON，避免资源型攻击影响工作机；风险由无上限控制流直接确认。
2. 未逐格式做 fuzzing；未覆盖恶意公式、极端共享字符串表和深层 JSON 的库级行为。
3. 未改源码、未补测试。

## 修复优先级 Top 5

1. 立即封堵数据工厂 `dataset_id` 越界递归删除。
2. 给所有本地文件读取建立主进程授权、真实路径和尺寸/展开量上限。
3. 修复零有效读数 `qualityScore=1` 的假绿。
4. 严格解析数值和时间戳，禁止截断/日期滚动。
5. 为数据工厂验收增加从落盘文件经正式入口重读的独立 oracle。

---

## 修复复验记录（2026-07-27）

本批 7 项已全部修复，状态为 **7/7 已关闭**。

| 编号 | 状态 | 修复结果 |
|---|---|---|
| B3-01 | ✅ | `dataset_id` 收紧为安全单目录名；删除前证明目标是输出根直接子目录，并以临时目录生成后原子替换。 |
| B3-02 | ✅ | 文件读取增加真实路径、普通文件、字节上限；CSV/JSON/XLSX 增加行列、单元格、展开规模与结构深度边界。 |
| B3-03 | ✅ | 零有效读数改为 `UNASSESSABLE`（`qualityScore:null`），正式导入不再得到 100% 假绿。 |
| B3-04 | ✅ | 三条导入链统一使用完整词法匹配后的 `parseFloat`，尾随垃圾、隐式单位和未声明千分位进入坏行。 |
| B3-05 | ✅ | 时间戳仅接受明确格式，逐字段校验真实日历日期；含 offset 的 ISO 统一到 UTC。 |
| B3-06 | ✅ | 数据工厂回归新增独立落盘 oracle：从生成的 XLSX 重新读取，按固定手算夹具和跨表引用独立复算，不读取 `PipelineResult/TruthLedger`。 |
| B3-07 | ✅ | CSV 改为有界状态机，支持引号内 CR/LF；未闭合引号稳定阻断，不再错位继续。 |

复验证据：`test/v60-external-review-b3.js` 覆盖越界目录、资源上限、空数据、严格数字/日期、危险 JSON、多行 CSV 与独立 oracle；完整 `npm run verify` 退出码 0。
