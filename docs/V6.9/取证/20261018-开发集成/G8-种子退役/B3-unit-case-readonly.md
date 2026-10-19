# B3 单位大小写定位（只读）

`test/v68-b3-tag-header-ranking.js` 的目标字段是 `fcc_energy_electricity_amount`，测试第 115–119 行要求候选 `suggested_source_unit === 'kWh'`；确认映射时又提交 `source_unit: 'kWh'`。在本次 v119 门中，映射候选的 `suggested_source_unit` 实际为 `'kwh'`，所以门为 13/14，唯一失败是 `'kwh' !== 'kWh'`。规范读数的 SQL 断言已通过，不是本次 G8 查询迁移造成的失败。

定位到的当前口径：`resources/industry-packs/fcc.cgpack` 中该字段字典单位是 `kWh`，`importPack` 对 field_dictionary 的 `f.unit` 原样写入；隔离库实查 `field_dictionary.unit='kWh'`。但 `industry-pack-service.ts` 在导入单位字典时会将 `unit_code` 规范化为小写；隔离数据库实查有关换算行是 `unit_conversions.from_unit='kwh'`。`automatic-mapping-decision-service.ts` 的 `registeredCompatibleUnitOptions` 从 `unit_conversions.from_unit` 取 `unit_code`，而 `suggestedSourceUnit` 直接返回匹配项的 `unit_code`，故该候选返回 `'kwh'`。服务不把 UI 的 `display_label` 混作提交代码。

V6.9 list 对 G6 单位界面的既有决定是“下拉优先展示服务端 `display_label`，提交仍只传 `unit_code`”。按该契约，当前自动映射候选的规范代码 `kwh` 是预期值；`kWh` 是用于显示/来源文本的大小写形式。现证据更支持 B3 测试将显示大小写当成规范 unit code 的旧假设，而不是产品解析错误。建议后续将断言改为比较规范化后的单位代码（`normalize(kWh) === kwh`），并另断言显示标签（若此候选确有 `display_label`）；不要为通过这条断言改 product unit code 语义。此项仅为只读判断，未修改 B3 测试或产品代码。

可核实位置：

- 测试目标与精确大小写断言：`test/v68-b3-tag-header-ranking.js` 第 115–119 行。
- 字段字典中 `kWh`：`resources/industry-packs/fcc.cgpack` 的 `fcc_energy_electricity_amount` 条目。
- 单位代码小写化：`src/services/industry-pack-service.ts` 第 763 行。
- 候选 `unit_code` 来自 `unit_conversions.from_unit`，提示值返回候选代码：`src/services/automatic-mapping-decision-service.ts` 第 1046–1050、1089–1117 行。
- 界面展示与提交分离的既有裁定：`docs/V6.9/list.md` 第 340 行。
- 隔离库查询实测：`E:\CogniG-scratch\v69-legacy-historian-fixtures-20261019\b3-unit-probe.log`，exit `0`。
