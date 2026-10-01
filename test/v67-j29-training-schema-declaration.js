'use strict';

/*
 * V6.7 J29 · 入池训练必须先声明特征/标签列（TC67-J29-TRAINING-SCHEMA-DECLARATION）
 *
 * ── 现场（首客真机）────────────────────────────────────────────────────────
 * 化验时滞配对预览出 1351 条可配对样本 → 专家批准 → 提交入池，结果：
 *   model_training_runs #2 status=failed
 *   failure_reason「训练失败: 未配置 Schema（特征/标签列）。请先在「ML 服务监控 →
 *   指标角色配置」中选择标签列…」
 * 客户走的是数据接入里的「提交配对入池」，这条路从头到尾没有一处提过
 * 还要先去另一个页面配 Schema。
 *
 * 根因：G0 行业包平台化删掉了 Python 侧"没配 schema 就按针状焦硬编码列猜"的回退
 *（删得对——否则在 FCC 上会误用针状焦字段），但补 `setSchema` 只补了
 * 「从归档任务训练」一条路；**数据接入的两条入池路径一条都没补**。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 角色判定只认字段字典的 `field_category`：产品/中间产物=标签，其余=特征；
 * ② 派生统计列（`__std` 等）归特征，标签的标准差不是预测目标；
 * ③ 血缘/治理元数据键与字典里不存在的幻影列一律不进 schema；
 * ④ **每一条会调 `trainFromSamples` 的生产路径，都必须在同一段里先声明 schema**——
 *    这是本缺陷的形态：删了回退却漏补一处，新增入池路径同样会漏。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');

const root = path.resolve(__dirname, '..');

const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};

const {
  splitTrainingSchemaColumns,
} = require(path.join(root, 'dist', 'services', 'training-schema-columns'));

let passed = 0;
const ok = () => { passed += 1; };

function database() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE field_dictionary (
    field_code TEXT PRIMARY KEY, field_name TEXT, field_category TEXT, process_code TEXT);`);
  const rows = [
    ['fcc_rxn_temp', '反应温度', 'process'],
    ['fcc_cat_to_oil', '剂油比', 'process'],
    ['fcc_rm_vgo_ccr', 'VGO 残炭值', 'raw_material'],
    ['fcc_prod_gasoline_ron', '催化汽油 RON', 'product'],
    ['fcc_prod_slurry_ash', '油浆灰分', 'intermediate'],
  ];
  for (const [code, name, category] of rows) {
    db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, process_code) VALUES (?,?,?,?)')
      .run(code, name, category, 'fcc');
  }
  return db;
}

// ── ① 角色按字段字典判定 ────────────────────────────────────────────────────
{
  const db = database();
  const { featureCols, labelCols } = splitTrainingSchemaColumns(db, [
    'fcc_rxn_temp', 'fcc_cat_to_oil', 'fcc_rm_vgo_ccr',
    'fcc_prod_gasoline_ron', 'fcc_prod_slurry_ash',
  ]);
  assert.deepStrictEqual(labelCols.sort(), ['fcc_prod_gasoline_ron', 'fcc_prod_slurry_ash'],
    '预测目标必须是产品/中间产物质量字段');
  assert.deepStrictEqual(featureCols.sort(), ['fcc_cat_to_oil', 'fcc_rm_vgo_ccr', 'fcc_rxn_temp'],
    '工艺/原料参数必须是输入特征');
  db.close();
  ok();
}

// ── ② 派生统计列归特征；标签的标准差不是预测目标 ─────────────────────────────
{
  const db = database();
  const { featureCols, labelCols } = splitTrainingSchemaColumns(db, [
    'fcc_rxn_temp', 'fcc_rxn_temp__std', 'fcc_prod_gasoline_ron', 'fcc_prod_gasoline_ron__std',
  ]);
  assert.deepStrictEqual(labelCols, ['fcc_prod_gasoline_ron'],
    '只有标签字段本身是预测目标，它的统计派生列不是');
  assert(featureCols.includes('fcc_prod_gasoline_ron__std'),
    '标签字段的标准差应作为特征保留，而不是丢掉');
  assert(featureCols.includes('fcc_rxn_temp__std'));
  db.close();
  ok();
}

// ── ③ 元数据键与幻影列不进 schema ───────────────────────────────────────────
{
  const db = database();
  const { featureCols, labelCols, ignored } = splitTrainingSchemaColumns(db, [
    '_task_id', '_source_lineage_ids', '_production_batch_id', 'regime_index',
    'fcc_rxn_temp', 'fcc_prod_gasoline_ron', 'ghost_field_not_in_dictionary',
  ]);
  const all = [...featureCols, ...labelCols];
  assert(!all.some(col => col.startsWith('_')),
    `血缘/治理元数据进了训练契约：${all.filter(col => col.startsWith('_')).join('、')}`);
  assert(!all.includes('ghost_field_not_in_dictionary'),
    '字典里不存在的幻影列进了训练契约——这正是 M4a 那条历史重大缺陷的形态');
  assert(ignored.includes('ghost_field_not_in_dictionary'), '被忽略的列要如实返回，供排障');
  db.close();
  ok();
}

// ── ④ 说不清角色时不得凑一个 schema ─────────────────────────────────────────
{
  const db = database();
  const onlyFeatures = splitTrainingSchemaColumns(db, ['fcc_rxn_temp', 'fcc_cat_to_oil']);
  assert.deepStrictEqual(onlyFeatures.labelCols, [],
    '没有产品/中间产物字段时不得把工艺参数硬凑成预测目标');
  db.close();
  ok();
}

// ── ⑤ 每条入池训练路径都必须先声明 schema ───────────────────────────────────
// 这是缺陷的形态本身：Python 侧的兜底删掉后，只补了一处调用点。
{
  // V6.8 S3-2（S3-b）：归档训练主体已纯移动到 archive-training-service，入池调用点随之换了文件。
  const files = ['src/services/historian-import-service.ts', 'src/main/ipc/ml.ts', 'src/services/archive-training-service.ts', 'src/main/ipc/ml-training.ts'];
  const callSites = [];
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!/mlBridgeService\.trainFromSamples\(/.test(line)) return;
      // 声明可以在同一条路径上更靠前的位置（ml.ts 在开训练闸之前就 setSchema），
      // 所以取整段上文，而不是紧邻几行。
      const before = lines.slice(Math.max(0, index - 120), index).join('\n');
      callSites.push({ file, line: index + 1, before });
    });
  }
  assert(callSites.length >= 2,
    `只找到 ${callSites.length} 处入池训练调用（应 >=2），本段会变成恒真断言`);
  const missing = callSites.filter(site =>
    !/declareTrainingSchema\(|setSchema\(/.test(site.before));
  assert.deepStrictEqual(missing.map(site => `${site.file}:${site.line}`), [],
    '这些入池训练路径没有在调用前声明特征/标签列，训练会直接失败在"未配置 Schema"：'
    + missing.map(site => `${site.file}:${site.line}`).join('、'));
  ok();
}

console.log(`v67-j29-training-schema-declaration: ${passed}/5 passed`);
