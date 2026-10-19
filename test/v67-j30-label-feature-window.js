'use strict';

/*
 * V6.7 J30 · 化验配对样本的特征时段门（TC67-J30-LABEL-FEATURE-WINDOW）
 *
 * ── 现场（首客真机）────────────────────────────────────────────────────────
 * 训练链全部打通、模型也训出来了，但 11 个目标的 R² 全部 ≈ **−0.001**——什么都没学到。
 * 根因不在算法：`pairLabelsWithFeatures` 为同一个稳态窗内的**每一条化验值**各生成一行样本，
 * 而特征取的是 `steady_state_windows.stats_json` 的**整窗统计**（首客窗长 4.7 天）。
 * 于是同窗 1351 行的特征向量**逐位相同**，只有标签不同：
 *   · 模型看到的是"同一个 x 对应一千多个不同的 y" ⇒ 只能学常数；
 *   · 有效样本量实为窗数（2），而收据把 samples 记作 1353；
 *   · 默认 random_kfold 还把同窗样本切进不同折——同一个特征向量同时坐在训练集和验证集里。
 *
 * ── 这不是设计取舍，是实现没有执行既有契约 ────────────────────────────────
 * `quality_lag_configs` 早就逐字段规定了这条化验值对应哪段工况：
 *   [采样时刻 − lag_minutes_max, 采样时刻 − lag_minutes_min]，按 `aggregation` 聚合。
 * `SteadyAlignmentService` 一直把 lag 区间与 aggregation 原样返回，
 * `task-context-builder` 甚至把这句话写进提示词讲给大模型听——唯独训练装配从没用过它。
 *
 * ── 守什么（能力，不是实现）──────────────────────────────────────────────
 * ① 同一个窗内、采样时刻不同的两条化验值，**特征向量必须不同**（这条是本缺陷的本体）；
 * ② 特征取值只能来自契约规定的时段，时段外的点不得混入；
 * ③ 时段内点数 < 2 时不得产出 `__std`（一个点没有波动可言，写 0 是编造"该时段很稳"）；
 * ④ 时段内一个点都没有时不得用整窗均值顶替——如实报"取不到"；
 * ⑤ 聚合口径按契约走（mean / median / nearest 各自成立）；
 * ⑥ 特征语义换了就必须换契约版本号，且两端（TS / Python）字节级一致。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');

const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    // ml-training.ts 在模块加载时就要 ipcMain/dialog/BrowserWindow；本门只调它的纯函数，
    // 给最小桩即可（不介入被测逻辑）。
    return {
      app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => root },
      ipcMain: { handle() {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
    };
  }
  return _origLoad.apply(this, arguments);
};

const {
  SteadyWindowSampleIndex,
} = require(path.join(root, 'dist', 'services', 'label-window-feature-service'));
const schema = require(path.join(root, 'dist', 'shared', 'ml', 'window-feature-schema'));

let passed = 0;
const ok = () => { passed += 1; };

const WINDOW_START = '2026-06-16T06:00:00';
const WINDOW_END = '2026-06-20T23:00:00';
const FIELDS = ['fcc_rxn_temp', 'fcc_cat_to_oil'];

/** 造一个"窗内缓慢漂移"的过程序列：1 小时采样，温度每小时 +0.1℃、剂油比 +0.01。 */
function buildDatabase(options = {}) {
  const db = require(path.join(root, 'dist', 'main', 'database')).initDatabase(':memory:');
  const packService = require(path.join(root, 'dist', 'services', 'industry-pack-service'));
  const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
  packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
  const start = Date.parse(WINDOW_START);
  const pad = n => String(n).padStart(2, '0');
  const byField = new Map(FIELDS.map(field => [field, []]));
  for (let hour = 0; hour <= 113; hour++) {
    if (options.gapRange && hour >= options.gapRange[0] && hour <= options.gapRange[1]) continue;
    const d = new Date(start + hour * 3600_000);
    const at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      + `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    byField.get('fcc_rxn_temp').push({ sampledAt: at, value: 520 + hour * 0.1 });
    byField.get('fcc_cat_to_oil').push({ sampledAt: at, value: 6 + hour * 0.01 });
  }
  const receiptService = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
  const raw = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));
  const startAt = byField.get(FIELDS[0])[0].sampledAt;
  const endAt = byField.get(FIELDS[0]).at(-1).sampledAt;
  const batchId = receiptService.writeImportReceipt({
    fileName: 'j30-window.csv', fileSha256: require('crypto').createHash('sha256').update('j30-window').digest('hex'),
    rowCount: 228, timeFrom: startAt, timeTo: endAt, status: 'imported', importedBy: 'J30 gate', processCode: 'fcc',
    sourceDeclaredBy: 'gate', sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED',
  }, db);
  db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
    VALUES (?,NULL,'IMPORT',?)`).run(batchId, new Date().toISOString());
  const byTag = new Map();
  let columnIndex = 0;
  for (const field of FIELDS) {
    const tag = `J30-${field}`;
    raw.writeRawColumn(db, batchId, { tag, columnIndex: ++columnIndex }, byField.get(field));
    byTag.set(tag.toUpperCase(), { field_code: field, scale: 1, offset: 0 });
  }
  db.transaction(() => raw.deriveReceiptFields(db, batchId, { byTag, ignored: new Set() }, new Set(FIELDS)))();
  const windowId = Number(db.prepare(`INSERT INTO steady_state_windows
    (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
    VALUES (?, ?, ?, ?, 'confirmed', 'fcc', 'IMPORTED')`).run(batchId, WINDOW_START, WINDOW_END,
    JSON.stringify({ fields: Object.fromEntries(FIELDS.map(field => [field, {}])) })).lastInsertRowid);
  db.__j30WindowId = windowId;
  return db;
}

const indexOf = (db) => new SteadyWindowSampleIndex(db, db.__j30WindowId, WINDOW_START, WINDOW_END, FIELDS);
const atHour = (hour) => Date.parse(WINDOW_START) + hour * 3600_000;

// ── ① 同窗不同时刻的化验值，特征必须不同（本缺陷的本体）────────────────────
{
  const db = buildDatabase();
  const index = indexOf(db);
  const rows = [10, 40, 80].map(hour => index.buildFeatureRow({
    labelSampledAtMs: atHour(hour),
    lagMinutesMin: 0, lagMinutesMax: 60, aggregation: 'mean',
  }));
  const vectors = rows.map(row => FIELDS.map(field => row.features.get(field)?.value).join('|'));
  assert.strictEqual(new Set(vectors).size, vectors.length,
    `同一个窗内不同采样时刻的化验值，特征向量却相同：${vectors.join(' / ')}`
    + '——模型只能学出常数，这正是 R²≈0 的根因');
  // 漂移方向也要对：越晚的样本温度越高
  const temps = rows.map(row => row.features.get('fcc_rxn_temp').value);
  assert(temps[0] < temps[1] && temps[1] < temps[2],
    `特征没有跟随窗内工况漂移：${temps.join(' → ')}`);
  db.close();
  ok();
}

// ── ② 只取契约规定时段内的点 ────────────────────────────────────────────────
{
  const db = buildDatabase();
  const index = indexOf(db);
  // 标签在第 50 小时，时滞 60~120 分钟 ⇒ 特征时段 = 第 48~49 小时
  const row = index.buildFeatureRow({
    labelSampledAtMs: atHour(50),
    lagMinutesMin: 60, lagMinutesMax: 120, aggregation: 'mean',
  });
  const value = row.features.get('fcc_rxn_temp');
  const expected = ((520 + 48 * 0.1) + (520 + 49 * 0.1)) / 2;
  assert(Math.abs(value.value - expected) < 1e-9,
    `特征取值 ${value.value} 不是时段 [48h,49h] 的均值 ${expected}——时段外的点混进来了`);
  assert.strictEqual(value.n, 2, `时段内应恰好 2 个点，实得 ${value.n}`);
  // 整窗均值必须与之明显不同，否则这条断言区分不出新旧口径（防恒真）
  const wholeWindowMean = 520 + (113 / 2) * 0.1;
  assert(Math.abs(wholeWindowMean - expected) > 0.5,
    '夹具里整窗均值与时段均值太接近，这条断言区分不出口径，等于恒真');
  db.close();
  ok();
}

// ── ③ 点数 < 2 不得产出 __std ───────────────────────────────────────────────
{
  const db = buildDatabase();
  const index = indexOf(db);
  // 时滞固定（min=max=60）⇒ 时段退化成一个时刻，最多命中 1 个点
  const row = index.buildFeatureRow({
    labelSampledAtMs: atHour(50),
    lagMinutesMin: 60, lagMinutesMax: 60, aggregation: 'mean',
  });
  const value = row.features.get('fcc_rxn_temp');
  assert(value, '固定时滞下应当仍能取到该时刻的过程值');
  assert.strictEqual(value.n, 1);
  assert.strictEqual(value.std, null,
    '只有一个点却给出了标准差——那是编造"该时段很稳"，契约对 std 缺失的策略是显式降级');
  db.close();
  ok();
}

// ── ④ 时段内无点时不得用整窗均值顶替 ────────────────────────────────────────
{
  const db = buildDatabase({ gapRange: [40, 60] });
  const index = indexOf(db);
  const row = index.buildFeatureRow({
    labelSampledAtMs: atHour(50),
    lagMinutesMin: 0, lagMinutesMax: 30, aggregation: 'mean',
  });
  const value = row.features.get('fcc_rxn_temp');
  if (value) {
    // 允许退到最近点，但必须是**真实存在的点**，且不能是整窗均值
    const wholeWindowMean = 520 + (113 / 2) * 0.1;
    assert(Math.abs(value.value - wholeWindowMean) > 1e-9,
      '时段内没有点时用整窗均值顶替了——这正是 J30 缺陷本身');
    assert.strictEqual(value.nearestFallback, true, '退到最近点必须被如实标记');
  }
  db.close();
  ok();
}

// ── ⑤ 聚合口径按契约走 ─────────────────────────────────────────────────────
{
  const db = buildDatabase();
  const index = indexOf(db);
  const args = { labelSampledAtMs: atHour(50), lagMinutesMin: 0, lagMinutesMax: 180 };
  const mean = index.buildFeatureRow({ ...args, aggregation: 'mean' }).features.get('fcc_rxn_temp').value;
  const nearest = index.buildFeatureRow({ ...args, aggregation: 'nearest' }).features.get('fcc_rxn_temp').value;
  const med = index.buildFeatureRow({ ...args, aggregation: 'median' }).features.get('fcc_rxn_temp').value;
  assert(Math.abs(mean - nearest) > 1e-9,
    `mean 与 nearest 给出同一个值（${mean}），说明 aggregation 根本没被消费`);
  assert(Number.isFinite(med), 'median 口径必须可用');
  db.close();
  ok();
}

// ── ⑥ 语义换了就必须换版本号，且两端字节级一致 ──────────────────────────────
{
  assert.strictEqual(schema.WINDOW_FEATURE_SCHEMA_VERSION, 'winfeat.v2',
    '化验样本的特征取值口径变了，契约版本号必须跟着升——同名列换语义而版本不变，'
    + '等于骗过模型工件、训练快照与预测运行时的一致性比对');
  assert.notStrictEqual(schema.WINDOW_FEATURE_SCHEMA_V2_HASH, schema.WINDOW_FEATURE_SCHEMA_V1_HASH,
    '两版哈希相同 = 定义其实没变');
  assert.strictEqual(schema.WINDOW_FEATURE_SCHEMA_CURRENT_HASH, schema.WINDOW_FEATURE_SCHEMA_V2_HASH);
  // v1 必须原样冻结：迁移 v68 每次都会逐字节复验它
  assert.strictEqual(schema.WINDOW_FEATURE_SCHEMA_V1.version, 'winfeat.v1');
  const meanEntry = schema.WINDOW_FEATURE_SCHEMA_V2.entries.find(entry => entry.id === 'window.mean');
  assert(/lag_max|lag_min/.test(meanEntry.source),
    'v2 的 window.mean 必须把"按时滞区间取值"写进契约本身，而不是只改实现');

  // Python 镜像逐字节一致（跨端哈希是训练/预测口径比对的锚）
  let pythonHash = null;
  try {
    pythonHash = execFileSync('python', ['-c',
      'import sys; sys.path.insert(0, "ml/engines"); import window_feature_schema as w; print(w.SCHEMA_VERSION + " " + w.SCHEMA_HASH)'],
    { cwd: root, encoding: 'utf8' }).trim();
  } catch (error) {
    assert.fail(`无法运行 Python 镜像校验：${error.message}`);
  }
  assert.strictEqual(pythonHash, `winfeat.v2 ${schema.WINDOW_FEATURE_SCHEMA_V2_HASH}`,
    `Python 镜像与 TS 定义不一致（实得 ${pythonHash}）——两端口径分家，模型工件里的哈希就解释不了任何事`);
  ok();
}

// ── ⑦ 配对可重做 + 默认分组验证（修好了口径也要用得上）──────────────────────
{
  const historian = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
  assert(/window_feature_schema_hash === WINDOW_FEATURE_SCHEMA_CURRENT_HASH/.test(historian),
    '「已配对」必须只认按当前契约装配的行——否则契约升级后每条历史化验值都被幂等永久挡在门外，'
    + '修好了取值口径也用不上');
  assert(/replacePool = stalePairings > 0/.test(historian),
    '存在旧契约配对重做时必须整池替换：两种口径的样本混在一个池里训练，等于让模型同时学两套自变量定义');

  // 判据是**默认真的生效**，不是"源码里有那个常量"：直接调用那个函数。
  // （第一版断言扫的是源码里有没有 DEFAULT_ML_VALIDATION + group_batch 字样，
  //  把返回值改回 undefined 它照样绿——恒真断言，反例当场把它照了出来。）
  const { getConfiguredMlValidation } = require(path.join(root, 'dist', 'main', 'ipc', 'ml-training'));
  const fallback = getConfiguredMlValidation('fcc');
  assert(fallback, '没有显式配置时必须给出默认验证策略，而不是留空让 Python 兜底成随机 K 折');
  assert.strictEqual(fallback.mode, 'group_batch',
    `默认验证策略是 ${fallback.mode}：同窗/同批次样本高度相关，随机 K 折会把近邻放进验证集，分数虚高`);
  assert.strictEqual(fallback.groupField, '_production_batch_id',
    '分组键必须是训练池里被强制唯一锚定的生产批次身份');
  ok();

  // ── ⑧ 入池与侧车工件的读写互斥 ────────────────────────────────────────────
  // J30 现场：整池替换写 8.3MB data_pool.json 时训练失败在「ML 工件哈希不匹配」，
  // 而事后磁盘上池与清单逐位一致。写侧早已在 _artifact_lock 内"写盘+重签"成对完成（R33），
  // 读侧恢复模型却一把锁都不持——冷启动 prewarm 撞上写池那一瞬就必然失败。
  {
    const py = fs.readFileSync(path.join(root, 'ml', 'engines', 'training.py'), 'utf8');
    const restore = /def _restore_persisted_model\(self[\s\S]{0,2000}?def _restore_persisted_model_locked/.exec(py);
    assert(restore, '恢复模型必须拆出加锁入口，否则读侧与写侧无法互斥');
    assert(/with self\._artifact_lock:/.test(restore[0]),
      '恢复模型（校验清单 + 反序列化）必须持 _artifact_lock 与写池重签互斥'
      + '——否则冷启动预热撞上整池替换就报「ML 工件哈希不匹配」，而磁盘其实是一致的');
    assert(/waitForTrainStatusReady\(pc\)/.test(historian),
      '入池前必须等侧车预热结束：预热没走完就往池里写，等于自己制造那个并发窗口');
  }
  ok();
}

console.log(`v67-j30-label-feature-window: ${passed}/8 passed`);
