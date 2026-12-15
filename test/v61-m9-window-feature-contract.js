'use strict';

/* V6.1 M9 · 稳态窗任务特征契约对齐专项（TC61-WINFEAT-001～008，JS/TS 侧）。
 *
 * 被测缺陷（本轮读源码实测确认，非文档转述）：
 *   - 训练侧 historian 配对/稳态窗入池装配 `field`（mean）+ `field__std`（std）两列；
 *   - 预测侧 common.py:_extract_feature_row 只取 actual_value/value + T-2/T-1 导数，
 *     从不读 fluctuation_value、从不产出 __std → 训练有 __std 而预测静默中位数补齐；
 *   - 任务训练特征 buildFeatureContextForTask 同样不读 fluctuation_value，任务路径
 *     训练与 historian 路径训练的特征空间也不一致。三侧各写各的，无任何版本化契约。
 *
 * 判别力设计（吸取 M7/Q1 教训）：
 *   - 全部经真实服务入口：confirmWindows('task'/'ml_pool') / buildFeatureContextForTask /
 *     taskContextBuilder.build / pairLabelsWithFeatures(commit) / recordTrainingSnapshot。
 *     ML HTTP 边界用捕获桩替代（那是进程外调用，不是被测逻辑）。
 *   - 003/004/006/007 任一方向断反都会红：落表不写 fluctuation、特征不产 __std、
 *     样本不装 __std，分别对应本契约的三条断点。
 *   - Python 侧 009～012 在 test/v61-m9-window-feature-runtime.py（独立进程）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

// v1 定版哈希（**冻结**：v68 每次迁移都会逐字节复验，改 v1 会让所有存量库炸在迁移上）。
const PINNED_HASH = 'a54d2891711b48561cd57b661eb40da869bcdf31c919604cec883d396e1a4347';
// V6.7 J30：当前契约 winfeat.v2 的钉值（化验配对样本改按时滞时段取特征）。
const PINNED_HASH_V2 = 'e98a1c9fab9d5340e76665913002ef25fd4eea97c4cb47e0533f7ff2419b06e5';

function localNaive(ms, sep) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${sep || 'T'}`
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m9-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm9.db'));
    let db = database.getDatabase();

    const wfs = require(path.join(root, 'dist', 'shared', 'ml', 'window-feature-schema'));
    const mig = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const mig117 = require(path.join(root, 'dist', 'main', 'migrations', 'v117'));
    const mig118 = require(path.join(root, 'dist', 'main', 'migrations', 'v118'));
    const mig119 = require(path.join(root, 'dist', 'main', 'migrations', 'v119'));
    const histSvc = require(path.join(root, 'dist', 'services', 'historian-import-service')).historianImportService;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
    const mlBridge = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const { recordTrainingSnapshot } = require(path.join(root, 'dist', 'services', 'ml-lineage-invalidation-service'));
    const { ingestObservations } = require(path.join(root, 'dist', 'services', 'observation-ingestion-service'));
    const { writeImportReceipt } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const { writeRawColumn, deriveReceiptFields } = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));

    // ── TC61-WINFEAT-001：契约定义完整性与哈希钉死 ─────────────────────────
    {
      assert.strictEqual(wfs.WINDOW_FEATURE_SCHEMA_V1_VERSION, 'winfeat.v1', '001: v1 版本常量必须冻结');
      assert.strictEqual(wfs.WINDOW_FEATURE_SCHEMA_V1_HASH, PINNED_HASH,
        '001: v1 契约哈希必须等于钉死值（v68 逐字节复验它；改 v1 会让所有存量库炸在迁移上）');
      // V6.7 J30：当前契约是 v2——化验配对样本的特征从"整窗统计"改成"该化验值对应的工况时段统计"。
      assert.strictEqual(wfs.WINDOW_FEATURE_SCHEMA_VERSION, 'winfeat.v2', '001: 当前契约版本必须是 winfeat.v2');
      assert.strictEqual(wfs.WINDOW_FEATURE_SCHEMA_CURRENT_HASH, PINNED_HASH_V2,
        '001: v2 契约哈希必须等于钉死值');
      // 升版**只允许**改 window.mean / window.std 的取值来源描述：
      // 条目集合、启用面、后缀、落表列、缺失策略一律不得动（动了就是又一次语义变更）。
      {
        const v1ById = Object.fromEntries(wfs.WINDOW_FEATURE_SCHEMA_V1.entries.map(e => [e.id, e]));
        const v2ById = Object.fromEntries(wfs.WINDOW_FEATURE_SCHEMA_V2.entries.map(e => [e.id, e]));
        assert.deepStrictEqual(Object.keys(v2ById).sort(), Object.keys(v1ById).sort(), '001: v2 不得增删条目');
        for (const id of Object.keys(v1ById)) {
          const a = v1ById[id], b = v2ById[id];
          for (const key of ['family', 'suffix', 'literal_key', 'enabled', 'task_column', 'missing_policy']) {
            assert.deepStrictEqual(b[key], a[key], `001: v2 不得改动 ${id}.${key}`);
          }
          const sourceChanged = ['window.mean', 'window.std'].includes(id);
          if (!sourceChanged) {
            assert.strictEqual(b.source, a.source, `001: v2 只应改 mean/std 的取值来源，${id} 不该变`);
          } else {
            assert.notStrictEqual(b.source, a.source, `001: ${id} 的取值来源必须在 v2 里写清楚`);
            assert.ok(/lag_max|lag_min/.test(b.source),
              `001: ${id} 必须把"按时滞区间取值"写进契约本身，而不是只改实现`);
          }
        }
      }
      const entries = wfs.WINDOW_FEATURE_SCHEMA_CURRENT.entries;
      const byId = Object.fromEntries(entries.map(e => [e.id, e]));
      assert.strictEqual(entries.length, 17, '001: v1 必须恰好 17 个条目（增删条目 = 新版本）');
      // 启用面：mean/std 启用且策略正确；slope/min/max/n 是已声明保留位（不消费）。
      assert.strictEqual(byId['window.mean'].enabled, true, '001: window.mean 必须启用');
      assert.strictEqual(byId['window.std'].enabled, true, '001: window.std 必须启用');
      assert.strictEqual(byId['window.std'].task_column, 'fluctuation_value', '001: std 落表列必须钉死');
      assert.strictEqual(byId['window.std'].missing_policy, 'report_degraded',
        '001: std 缺失策略必须是显式降级（TC61-NEG-032）');
      for (const off of ['window.slope', 'window.min', 'window.max', 'window.n']) {
        assert.strictEqual(byId[off].enabled, false, `001: ${off} 必须是保留位（声明≠可用）`);
      }
      // 键空间工具：后缀锚定末尾、最长匹配；field_code 自带 __ 不得被劈错。
      const c1 = wfs.classifyWindowFeatureKey('pc__temp__std');
      assert.deepStrictEqual([c1.field, c1.suffix, c1.entryId], ['pc__temp', '__std', 'window.std'],
        '001: pc__temp__std 必须拆成 field=pc__temp + __std（不许按第一个 __ 劈开）');
      const c2 = wfs.classifyWindowFeatureKey('pc__temp');
      assert.deepStrictEqual([c2.field, c2.suffix, c2.entryId], ['pc__temp', '', 'window.mean'],
        '001: 裸字段码是基础均值特征');
      const c3 = wfs.classifyWindowFeatureKey('dq_flag_count');
      assert.strictEqual(c3.field, null, '001: 标量字面键不属于任何字段');
      assert.strictEqual(wfs.isEnabledWindowStatFeatureKey('pc__temp__std'), true, '001: __std 属启用窗统计族');
      assert.strictEqual(wfs.isEnabledWindowStatFeatureKey('pc__temp__slope'), false, '001: 保留位不算启用窗特征');
      assert.strictEqual(wfs.windowStdFeatureKey('F1'), 'F1__std', '001: std 键规则钉死');
      console.log('TC61-WINFEAT-001 通过：winfeat.v1 定义完整、哈希钉死、键空间工具正确');
    }

    // ── TC61-WINFEAT-002：v68 迁移产物与反向可执行 ─────────────────────────
    {
      const head = db.pragma('user_version', { simple: true });
      assert.ok(head >= 68, `002: 迁移 head 必须 ≥ v68（实际 ${head}）`);
      const row = db.prepare('SELECT version, definition_json, schema_hash, deprecated_at FROM ml_window_feature_schemas WHERE version=?')
        .get('winfeat.v1');
      assert.ok(row, '002: 契约种子行必须存在');
      assert.strictEqual(row.schema_hash, PINNED_HASH, '002: 库内契约哈希必须与钉死值一致');
      assert.strictEqual(row.definition_json, wfs.WINDOW_FEATURE_SCHEMA_V1_JSON,
        '002: 库内 definition_json 必须与代码规范化串字节级一致（Python 按字节重算哈希）');
      // V6.7 J30：v2 登记在册，v1 保留且标记弃用——**不删 v1**：
      // 存量模型工件与训练快照里记的还是 v1 哈希，删掉就再也解释不了那些模型按什么口径训的。
      const rowV2 = db.prepare('SELECT definition_json, schema_hash FROM ml_window_feature_schemas WHERE version=?')
        .get('winfeat.v2');
      assert.ok(rowV2, '002: winfeat.v2 契约行必须存在（迁移 v96）');
      assert.strictEqual(rowV2.schema_hash, PINNED_HASH_V2, '002: 库内 v2 哈希必须与钉死值一致');
      assert.strictEqual(rowV2.definition_json, wfs.WINDOW_FEATURE_SCHEMA_CURRENT_JSON,
        '002: 库内 v2 definition_json 必须与代码规范化串字节级一致');
      assert.ok(row.deprecated_at, '002: 升版后 winfeat.v1 必须被标记弃用');
      for (const t of ['ml_training_snapshots', 'analysis_tasks']) {
        const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
        assert.ok(cols.includes('window_feature_schema_hash'), `002: ${t} 必须有契约哈希列`);
      }
      assert.ok(typeof mig.V68_REVERSE_SQL === 'string' && mig.V68_REVERSE_SQL.includes('ml_window_feature_schemas'),
        '002: 必须导出 V68_REVERSE_SQL 且覆盖注册表');
      // 反向 → 重迁闭环（在独立副本上执行，不动主测试库）
      const copyPath = path.join(dir, 'm9-reverse.db');
      db.exec(`VACUUM INTO '${copyPath.replace(/'/g, "''")}'`);
      database.closeDatabase();
      {
        const BetterSqlite = require('better-sqlite3');
        const d = new BetterSqlite(copyPath);
        // The v68 round-trip runs on a current-schema copy; unwind later empty packages first.
        require('./domains/migration-reliability').reverseEvidenceFixturePacks(d, mig);
        mig119.reverseV119ForTest(d);
        mig118.reverseV118ForTest(d);
        mig117.reverseV117ForTest(d);
        d.exec(mig.V68_REVERSE_SQL);
        d.pragma('user_version = 67');
        const gone = d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_window_feature_schemas'").get();
        assert.ok(!gone, '002: 反向脚本必须真的摘掉注册表');
        const taskCols = d.prepare('PRAGMA table_info(analysis_tasks)').all().map(c => c.name);
        assert.ok(!taskCols.includes('window_feature_schema_hash'), '002: 反向必须摘掉任务契约哈希列');
        d.close();
      }
      database.initDatabase(copyPath);
      {
        const d2 = database.getDatabase();
        assert.ok(d2.pragma('user_version', { simple: true }) >= 68, '002: 重迁必须回到 v68');
        const re = d2.prepare('SELECT schema_hash FROM ml_window_feature_schemas WHERE version=?').get('winfeat.v1');
        assert.ok(re && re.schema_hash === PINNED_HASH, '002: 重迁必须回补契约种子行');
      }
      database.closeDatabase();
      database.initDatabase(path.join(dir, 'm9.db'));
      db = database.getDatabase(); // 句柄随重开失效，必须重取
      console.log('TC61-WINFEAT-002 通过：v68 注册表/两列/种子行在位，反向→重迁闭环可执行');
    }

    // ── 夹具：工艺、字段、稳态窗 ───────────────────────────────────────────
    const DAY = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const winStart = localNaive(nowMs - 30 * DAY);
    const winEnd = localNaive(nowMs - 30 * DAY + 3 * 60 * 60 * 1000);
    const ts = localNaive(nowMs);

    db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('M9-PC','M9 特征契约工艺')`).run();
    graphRepo.upsertField({ field_code: 'M9_TEMP', field_name: 'M9温度', unit: '℃', field_category: 'process' });
    graphRepo.upsertField({ field_code: 'M9_PRES', field_name: 'M9压力', unit: 'MPa', field_category: 'process' });
    graphRepo.upsertField({ field_code: 'M9_SOFT', field_name: 'M9软化点', unit: '℃', field_category: 'product' });
    db.prepare("UPDATE field_dictionary SET process_code='M9-PC' WHERE field_code IN ('M9_TEMP','M9_PRES','M9_SOFT')").run();
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,x,y,process_code,is_active)
      VALUES ('M9-NODE-1','reactor','M9 反应器','R-M9',0,0,'M9-PC',1)`).run();
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id, field_code, is_external_send)
      VALUES ('M9-NODE-1','M9_TEMP',1)`).run();
    // V6.1 M6 起，稳态窗入池与化验配对都是正式训练入口，必须先过数据质量准入门。
    // 这不是为了让测试变绿而放宽：夹具现在必须满足一条**真实的生产前置**——
    // 没有质量评估的数据本来就不该进正式训练池。等级 A 是本专项的输入前提，
    // H1 如何算出等级由 M7 专项负责。
    {
      let seq = 0;
      for (const fc of ['M9_TEMP', 'M9_PRES', 'M9_SOFT']) {
        db.prepare(`INSERT INTO data_quality_assessments
          (id, entity_type, entity_id, grade, overall_score, gate_status, rule_version, assessed_at, assessed_by)
          VALUES (?,'field_series',?,'A',0.95,'passed','H1-v1',?,'M9测试')`)
          .run(`m9-assess-${++seq}`, fc, new Date().toISOString());
      }
    }

    const STD_TEMP = 1.2, MEAN_TEMP = 520.5, MEAN_PRES = 2.4, STD_PRES = 0.05;
    const statsJson = JSON.stringify({
      __meta: { method: 'cao_rhinehart_r', regime_index: 0 }, // 保留键：绝不许落成幻影特征/测点
      M9_TEMP: { mean: MEAN_TEMP, std: STD_TEMP, slope: 0.01, n: 30 },
      M9_PRES: { mean: MEAN_PRES, std: STD_PRES, slope: 0, n: 30 },
    });
    db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
      VALUES (NULL, ?, ?, ?, 'candidate', 'M9-PC')`).run(winStart, winEnd, statsJson);
    const winId = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;

    // ── V6.7 J30：窗内真实过程点 ──────────────────────────────────────────────
    // 化验配对样本的特征不再取整窗统计，而取"这条化验值对应的工况时段"统计
    //（时段由 quality_lag_configs 逐字段规定）。因此夹具必须有**原始过程点**——
    // 只有 stats_json 谈不上"哪一段工况"。
    // 温度在窗内从 519.0 线性升到 522.0：整窗均值恰好等于 MEAN_TEMP(520.5)，
    // 而任一子时段的均值都与它不同——这样 007 才能把"取窗均值"这个旧缺陷钉死。
    const WIN_POINT_STEP_MIN = 10;
    const WIN_SPAN_MIN = 180;
    {
      // 过程点经正式原值入口推导到规范观测；回执绑定台账使统一读口可证明来源。
      const tempReadings = [];
      const pressureReadings = [];
      for (let minute = 0; minute <= WIN_SPAN_MIN; minute += WIN_POINT_STEP_MIN) {
        const at = localNaive(nowMs - 30 * DAY + minute * 60 * 1000);
        tempReadings.push({ sampledAt: at.replace(' ', 'T'), value: 519 + 3 * (minute / WIN_SPAN_MIN) });
        pressureReadings.push({ sampledAt: at.replace(' ', 'T'), value: MEAN_PRES });
      }
      const procImpId = writeImportReceipt({
        fileName: 'm9-proc.csv', fileSha256: 'c'.repeat(64), rowCount: 38,
        timeFrom: tempReadings[0].sampledAt, timeTo: tempReadings[tempReadings.length - 1].sampledAt,
        status: 'imported', importedBy: 'M9测试', processCode: 'M9-PC',
        sourceDeclaredBy: 'M9测试', sourceDeclaredAt: ts,
      }, db);
      db.transaction(() => {
        writeRawColumn(db, procImpId, { tag: 'M9_TEMP', columnIndex: 0 }, tempReadings);
        writeRawColumn(db, procImpId, { tag: 'M9_PRES', columnIndex: 1 }, pressureReadings);
        deriveReceiptFields(db, procImpId, {
          byTag: new Map([
            ['M9_TEMP', { field_code: 'M9_TEMP', scale: 1, offset: 0 }],
            ['M9_PRES', { field_code: 'M9_PRES', scale: 1, offset: 0 }],
          ]),
          ignored: new Set(),
        });
        db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,reason,created_at)
          VALUES (?,'IMPORT',?)`).run(procImpId, ts);
      })();
      // 时滞策略：这条化验值对应"采样前 30~60 分钟"的工况。契约本来就支持逐字段配，
      // 只是训练装配此前从不消费它（J30 的根因）。
      processRepository.saveLagConfig({
        quality_field_code: 'M9_SOFT', process_field_code: 'M9_TEMP',
        lag_minutes_min: 30, lag_minutes_max: 60, aggregation: 'mean',
        note: 'M9 专项：J30 时滞时段取特征', enabled: true,
      });
    }

    // ── TC61-WINFEAT-003：稳态窗建任务——落表映射与任务契约哈希 ─────────────
    const confirmRes = await histSvc.confirmWindows([winId], 'task', { operatorName: 'M9测试' });
    const taskId = confirmRes.taskIds[0];
    {
      const rows = db.prepare(`SELECT field_code, actual_value av, current_value cv, average_value avgv,
          fluctuation_value fl FROM task_process_metric_values WHERE task_id=? ORDER BY field_code`).all(taskId);
      const byFc = Object.fromEntries(rows.map(r => [r.field_code, r]));
      assert.strictEqual(byFc.M9_TEMP.av, MEAN_TEMP, '003: mean 必须落 actual_value');
      assert.strictEqual(byFc.M9_TEMP.cv, MEAN_TEMP, '003: mean 必须落 current_value');
      assert.strictEqual(byFc.M9_TEMP.avgv, MEAN_TEMP, '003: mean 必须落 average_value');
      assert.strictEqual(byFc.M9_TEMP.fl, STD_TEMP, '003: std 必须落 fluctuation_value（契约 window.std 落点）');
      assert.strictEqual(byFc.M9_PRES.fl, STD_PRES, '003: 第二字段 std 同样落 fluctuation_value');
      // 契约哈希必须随落表写到任务上（手工任务为 NULL，窗统计任务必须有）。
      const hash = db.prepare('SELECT window_feature_schema_hash h FROM analysis_tasks WHERE id=?').get(taskId).h;
      assert.strictEqual(hash, PINNED_HASH_V2, '003: 窗统计任务必须记录当前（winfeat.v2）契约哈希');
      const manual = taskRepository.createTask({
        task_name: 'M9 手工任务对照', task_type: 'current_optimization', task_source: 'manual_create',
        confidentiality_level: 'normal', target_summary: 'M9 对照', creator_name: 'M9测试',
      });
      const manualHash = db.prepare('SELECT window_feature_schema_hash h FROM analysis_tasks WHERE id=?').get(manual.id).h;
      assert.strictEqual(manualHash, null, '003: 手工任务不是窗统计任务，契约哈希必须如实留空');
      console.log(`TC61-WINFEAT-003 通过：任务 #${taskId} 落表 mean→三列、std→fluctuation，契约哈希在列`);
    }

    // ── TC61-WINFEAT-004：任务训练特征必须产出 __std（训练侧对齐） ──────────
    {
      const fc = taskRepository.buildFeatureContextForTask(taskId);
      assert.ok(fc && fc.features, '004: 必须能构建任务特征上下文');
      assert.strictEqual(fc.features.M9_TEMP, MEAN_TEMP, '004: 基础特征 = mean');
      assert.strictEqual(fc.features.M9_TEMP__std, STD_TEMP,
        '004: 任务训练特征必须产出 M9_TEMP__std（此前不读 fluctuation_value，是契约断点）');
      assert.strictEqual(fc.features.M9_PRES__std, STD_PRES, '004: 第二字段 __std 同样产出');
      console.log('TC61-WINFEAT-004 通过：buildFeatureContextForTask 产出 mean + __std 同契约特征');
    }

    // ── TC61-WINFEAT-005：六层包暴露 fluctuation_value（预测 payload 输入） ──
    {
      const detail = processRepository.getTaskDetail(taskId);
      const pkg = taskContextBuilder.build(detail);
      const metrics = [];
      for (const area of pkg.layer3_process_dynamic || [])
        for (const stage of area.stages || [])
          for (const unit of stage.units || [])
            for (const m of unit.metrics || []) metrics.push(m);
      const temp = metrics.find(m => m.field_code === 'M9_TEMP');
      assert.ok(temp, '005: 六层包必须包含 M9_TEMP 测点');
      assert.strictEqual(temp.actual_value, MEAN_TEMP, '005: payload actual_value = mean');
      assert.strictEqual(temp.fluctuation_value, STD_TEMP,
        '005: payload 必须携带 fluctuation_value——预测侧 _extract_feature_row 据此产出 __std');
      console.log('TC61-WINFEAT-005 通过：六层包携带 fluctuation_value，预测输入契约闭合');
    }

    // 仅隔离 ML 进程边界；真实配置、准入、收据与审计仍走服务。捕获入池请求不代表训练成功。
    function capturePool(captured, schemas) {
      const original = { callMLService: mlBridge.callMLService, trainFromSamples: mlBridge.trainFromSamples,
        getTrainStatus: mlBridge.getTrainStatus, awaitTrainingOutcome: mlBridge.awaitTrainingOutcome,
        trainingVersionFor: mlBridge.trainingVersionFor };
      mlBridge.callMLService = async (route, body) => {
        assert.strictEqual(route, '/set_schema');
        assert.strictEqual(body.process_code, 'M9-PC');
        assert.strictEqual(body.config_revision, db.prepare("SELECT revision FROM ml_training_configs WHERE process_code='M9-PC'").get().revision);
        assert.deepStrictEqual(body.label_cols, ['M9_SOFT']);
        assert.ok(body.feature_cols.includes('M9_TEMP__std'));
        schemas.push(body);
        return { ok: true, process_code: body.process_code, config_revision: body.config_revision };
      };
      mlBridge.trainFromSamples = async (samples, pc, runId, replace, hash, contract) => {
        assert.strictEqual(pc, 'M9-PC');
        assert.strictEqual(samples.length, 1);
        assert.strictEqual(hash, PINNED_HASH_V2);
        assert.strictEqual(contract.revision, schemas.at(-1).config_revision);
        captured.push({ samples, pc, runId });
        return { ok: true, added: samples.length, total: samples.length };
      };
      mlBridge.getTrainStatus = async () => ({ status: 'idle', service_state: 'ready' });
      mlBridge.awaitTrainingOutcome = async () => ({ trained: false, timedOut: false, status: 'idle',
        message: '合成夹具仅捕获样本，未训练', metrics: {}, modelLoaded: false, sampleCount: 1 });
      mlBridge.trainingVersionFor = async () => assert.fail('未训练，不应读取训练工件');
      return () => Object.assign(mlBridge, original);
    }

    // ── TC61-WINFEAT-006：稳态窗入池样本键契约（ML 边界捕获桩） ─────────────
    {
      const captured = [], schemas = [];
      const restore = capturePool(captured, schemas);
      try {
        // 时间范围刻意错开 007 的化验命中窗——两个已确认同窗同工艺会让配对因歧义（2 命中）拒绝，
        // 那正是 M2 防错批的既有纪律，夹具不能自己踩上去。
        db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
          VALUES (NULL, ?, ?, ?, 'candidate', 'M9-PC')`).run(
          localNaive(nowMs - 10 * DAY), localNaive(nowMs - 10 * DAY + 3 * 60 * 60 * 1000), statsJson);
        const winId2 = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;
        const res = await histSvc.confirmWindows([winId2], 'ml_pool', { operatorName: 'M9测试' });
        assert.strictEqual(res.confirmed, 1, '006: ml_pool 确认必须成功');
        assert.strictEqual(res.mlTotal, 0);
        assert.match(res.warning || '', /没有产品质量标签.*未进入训练池/);
        assert.strictEqual(db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(winId2).status, 'confirmed');
        assert.deepStrictEqual([schemas.length, captured.length], [0, 0]);
        for (const table of ['model_training_candidates', 'ml_training_configs', 'model_training_runs']) {
          assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE process_code=?').get('M9-PC').n, 0);
        }

        // 正对照：独立时段、同一工艺，实走原始回执→规范观测→H1，不借用 field_series 等级。
        const times = [0, 1, 2, 3].map(h => localNaive(nowMs - 6 * DAY + h * 3600000));
        const symmetric = (m, s) => [m - s, m + s, m + s, m - s];
        const values = { M9_TEMP: symmetric(MEAN_TEMP, STD_TEMP), M9_PRES: symmetric(MEAN_PRES, STD_PRES),
          M9_SOFT: [78.4, 78.5, 78.6, 78.7] };
        const fields = Object.keys(values);
        const receipt = writeImportReceipt({
          fileName: 'm9-labelled.json', fileSha256: require('node:crypto').createHash('sha256').update(JSON.stringify({ times, values })).digest('hex'),
          rowCount: times.length, timeFrom: times[0], timeTo: times[3], status: 'imported', importedBy: 'M9测试',
          processCode: 'M9-PC', sourceDeclaredBy: 'M9测试', sourceDeclaredAt: ts,
        }, db);
        db.transaction(() => {
          fields.forEach((tag, columnIndex) => writeRawColumn(db, receipt, { tag, columnIndex },
            times.map((sampledAt, i) => ({ sampledAt, value: values[tag][i] }))));
          deriveReceiptFields(db, receipt, {
            byTag: new Map(fields.map(field_code => [field_code, { field_code, scale: 1, offset: 0 }])), ignored: new Set(),
          });
          db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES (?,'IMPORT',?)").run(receipt, ts);
        })();
        histSvc.runImportQualityAssessment(receipt, 'M9测试');
        const ids = fields.map(code => receipt + '#' + code).sort();
        for (const id of ids) {
          assert.deepStrictEqual(db.prepare("SELECT grade,gate_status FROM data_quality_assessments WHERE entity_type='import_receipt_field' AND entity_id=?").get(id),
            { grade: 'A', gate_status: 'PASS' }, '006: ' + id + ' 必须通过正式质量门');
        }
        const stats = JSON.parse(statsJson);
        for (const code of ['M9_TEMP', 'M9_PRES']) {
          stats[code].n = times.length;
          stats[code].slope = 0;
          const variance = values[code].reduce((v, x) => v + (x - stats[code].mean) ** 2, 0) / times.length;
          assert.ok(Math.abs(Math.sqrt(variance) - stats[code].std) < 1e-9);
        }
        const written = db.prepare(`INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
          SELECT batch_id,?,?,?,'candidate',process_code,data_origin FROM historian_import_batches
          WHERE batch_id=? AND process_code='M9-PC'`).run(times[0], times[3], JSON.stringify(stats), receipt);
        assert.strictEqual(written.changes, 1);
        const labelledId = Number(written.lastInsertRowid);
        const labelled = await histSvc.confirmWindows([labelledId], 'ml_pool', {
          operatorName: 'M9测试', labels: { [labelledId]: { M9_SOFT: values.M9_SOFT[2] } },
        });
        assert.deepStrictEqual([labelled.confirmed, labelled.mlTotal, labelled.training_shortfalls.length], [1, 1, 1]);
        assert.strictEqual(schemas.length, 1);
        assert.strictEqual(captured[0].samples[0]._steady_state_window_id, labelledId);
        assert.strictEqual(captured[0].samples[0].M9_SOFT, values.M9_SOFT[2]);
        const row = db.prepare(`SELECT r.status,c.dataset_snapshot_json FROM model_training_runs r
          JOIN model_training_candidates c ON c.id=r.candidate_id WHERE r.process_code='M9-PC' AND r.training_run_id=?`).get(captured[0].runId);
        assert.strictEqual(row.status, 'failed', '006: 捕获样本不能登记为训练成功');
        assert.deepStrictEqual(JSON.parse(row.dataset_snapshot_json).entities.map(ref => [ref.entityType, ref.entityId]).sort(),
          ids.map(id => ['import_receipt_field', id]));
      } finally {
        restore();
      }
      assert.strictEqual(captured.length, 1, '006: 单工艺样本必须只进一个工艺池');
      assert.strictEqual(captured[0].pc, 'M9-PC', '006: 样本必须路由到本工艺池');
      const sample = captured[0].samples[0];
      assert.strictEqual(sample.M9_TEMP, MEAN_TEMP, '006: 样本基础键 = mean');
      assert.strictEqual(sample.M9_TEMP__std, STD_TEMP, '006: 样本必须带 M9_TEMP__std（winfeat.v1 训练侧）');
      assert.strictEqual(sample.M9_PRES__std, STD_PRES, '006: 第二字段 __std 同在');
      for (const k of Object.keys(sample)) {
        assert.ok(!k.startsWith('__'), `006: 保留键 ${k} 不得落成幻影特征列`);
      }
      console.log('TC61-WINFEAT-006 通过：ml_pool 样本装配 field + field__std，无幻影列');
    }

    // ── TC61-WINFEAT-007：化验配对样本键契约与批本身份 ─────────────────────
    {
      // 已确认窗（003 产出）挂到唯一生产批次；化验值落在窗内。
      db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
        VALUES ('M9-PB1','M9-B-001','M9-PC','process','confirmed',?,?)`).run(ts, ts);
      db.prepare(`INSERT INTO batch_process_windows
        (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,alignment_method,created_at)
        VALUES ('M9-W-1','M9-PB1','M9-PC',?,?,'steady',?,0.9,'manual',?)`).run(winStart, winEnd, winId, ts);
      const labelAt = localNaive(nowMs - 30 * DAY + 60 * 60 * 1000); // 窗内 1 小时
      const impId = writeImportReceipt({
        fileName: 'm9-lab.csv', fileSha256: 'b'.repeat(64), rowCount: 1,
        timeFrom: labelAt, timeTo: labelAt, status: 'imported', importedBy: 'M9测试', processCode: 'M9-PC',
        sourceDeclaredBy: 'M9测试', sourceDeclaredAt: ts,
      }, db);
      db.transaction(() => {
        db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,reason,created_at)
          VALUES (?,'IMPORT',?)`).run(impId, ts);
        ingestObservations(db, impId, [{ fieldCode: 'M9_SOFT', sampledAt: labelAt, value: 78.5 }]);
      })();

      const captured = [], schemas = [];
      const restore = capturePool(captured, schemas);
      let pairRes;
      try {
        pairRes = await histSvc.pairLabelsWithFeatures({ commit: true });
      } finally {
        restore();
      }
      assert.strictEqual(pairRes.committed, 1, '007: 一条化验值必须配成一条样本');
      assert.deepStrictEqual([schemas.length, captured.length, pairRes.training_runs.length], [1, 1, 1]);
      assert.strictEqual(pairRes.training_runs[0].trained, false);
      const sample = captured[0].samples[0];
      // V6.7 J30：本用例原来断言"配对样本基础键 = 窗 mean"——那正是缺陷本身：
      // 同一个窗内的每条化验值都会拿到**同一个**特征向量，模型只能学出常数。
      // 现在断言升级为"特征 = 这条化验值对应工况时段的统计，且必须不同于整窗均值"，
      // 把旧口径钉死在这道既有门里（修好的行为从此有人看守）。
      {
        const labelMs = Date.parse(labelAt);
        const fromMs = labelMs - 60 * 60 * 1000;   // lag_max = 60min
        const toMs = labelMs - 30 * 60 * 1000;     // lag_min = 30min
        const expected = [];
        for (let minute = 0; minute <= WIN_SPAN_MIN; minute += WIN_POINT_STEP_MIN) {
          const at = Date.parse(localNaive(nowMs - 30 * DAY + minute * 60 * 1000));
          if (at >= fromMs && at <= toMs) expected.push(519 + 3 * (minute / WIN_SPAN_MIN));
        }
        assert.ok(expected.length >= 2,
          `007: 夹具时段内应有多个过程点（实得 ${expected.length}），否则下面的均值断言区分不出口径`);
        const expectedMean = expected.reduce((sum, v) => sum + v, 0) / expected.length;
        assert.ok(Math.abs(sample.M9_TEMP - expectedMean) < 1e-9,
          `007: 配对样本特征必须是时滞时段均值 ${expectedMean}，实得 ${sample.M9_TEMP}`);
        assert.notStrictEqual(sample.M9_TEMP, MEAN_TEMP,
          '007: 配对样本特征仍然等于整窗均值——同窗每条化验值会拿到同一个特征向量，模型只能学出常数');
        assert.ok(typeof sample.M9_TEMP__std === 'number' && sample.M9_TEMP__std > 0,
          '007: 时段内多点时必须给出真实的 __std');
        assert.notStrictEqual(sample.M9_TEMP__std, STD_TEMP, '007: __std 也必须是时段统计，不是整窗 std');
      }
      assert.strictEqual(sample.M9_SOFT, 78.5, '007: 标签列 = 化验值');
      assert.strictEqual(sample._production_batch_id, 'M9-PB1', '007: 批本身份必须是真实生产批次');
      assert.strictEqual(sample._source_kind, 'historian_label_pairing', '007: 来源种类钉死');
      assert.strictEqual(sample._steady_state_window_id, winId, '007: 窗身份钉死');
      for (const k of Object.keys(sample)) {
        assert.ok(!k.startsWith('__'), `007: 保留键 ${k} 不得落成幻影特征列`);
      }
      console.log('TC61-WINFEAT-007 通过：配对样本 mean+__std+标签+批本身份，契约闭合');
    }

    // ── TC61-WINFEAT-008：训练快照记录契约哈希（模型注册侧溯源） ────────────
    {
      const rec = recordTrainingSnapshot({
        processCode: 'M9-PC',
        samples: [{ M9_TEMP: MEAN_TEMP, M9_SOFT: 78.5, _task_id: 900001 }],
        featureFieldCodes: ['M9_TEMP'],
        targetFieldCodes: ['M9_SOFT'],
        qualityRuleVersion: 'quality-rules:not-declared',
        codeVersion: 'm9-test',
        modelSchemaVersion: 'features:M9_TEMP|targets:M9_SOFT',
        createdByName: 'M9测试',
        windowFeatureSchemaHash: wfs.WINDOW_FEATURE_SCHEMA_V1_HASH,
      });
      const row = db.prepare('SELECT window_feature_schema_hash h FROM ml_training_snapshots WHERE snapshot_id=?')
        .get(rec.snapshot_id);
      assert.strictEqual(row.h, PINNED_HASH, '008: 训练快照必须记录特征契约哈希');
      const legacy = recordTrainingSnapshot({
        processCode: 'M9-PC',
        samples: [{ M9_TEMP: MEAN_TEMP, M9_SOFT: 79.0, _task_id: 900002 }],
        featureFieldCodes: ['M9_TEMP'],
        targetFieldCodes: ['M9_SOFT'],
        qualityRuleVersion: 'quality-rules:not-declared',
        codeVersion: 'm9-test',
        modelSchemaVersion: 'features:M9_TEMP|targets:M9_SOFT',
        createdByName: 'M9测试',
      });
      const legacyRow = db.prepare('SELECT window_feature_schema_hash h FROM ml_training_snapshots WHERE snapshot_id=?')
        .get(legacy.snapshot_id);
      assert.strictEqual(legacyRow.h, null, '008: 未声明契约的快照必须如实留空，不伪造哈希');
      console.log('TC61-WINFEAT-008 通过：训练快照契约哈希可溯，历史口径如实留空');
    }

    // ── TC61-WINFEAT-013：契约阻断必须在 ML 服务边界就地转成异常 ────────────
    // 被测缺陷（协调者复核实测）：Python 阻断响应的 predictions 是空数组，
    // ruleEngineService.checkMLOutput 的守卫是 `!predictions`（空数组为真值），
    // 于是零违规 → passed=true → 「全部通过」。一次特征契约硬阻断跨进程后
    // 变成「ML 通过」继续外发，正是 M9 明令禁止的换路静默出数。
    // 且 saveMLPrediction 是 INSERT OR REPLACE——这条空预测还会覆盖已保存的有效基线。
    {
      const origHealthy = mlBridge.isHealthy;
      const origCall = mlBridge.callMLService;
      const okPayload = {
        prediction_json: JSON.stringify({ predictions: [{ field_code: 'M9_SOFT', predicted_value: 78.5 }] }),
        shap_json: '[]', anomaly_flags_json: null, model_version: 'm9-ok',
      };
      const blockedPayload = {
        prediction_json: JSON.stringify({ predictions: [], source: 'blocked', error: '特征契约不一致' }),
        shap_json: '[]', anomaly_flags_json: null, model_version: 'm9-blocked',
        blocked: true,
        error: '特征契约不一致，拒绝在漂移契约上静默预测：window_feature_schema_hash_mismatch',
        feature_alignment: { degraded: true, blockers: ['window_feature_schema_hash_mismatch'] },
      };
      try {
        mlBridge.isHealthy = async () => true;
        // 先落一次有效基线预测——没有它，"未被覆盖"这条断言没有判别力。
        mlBridge.callMLService = async () => okPayload;
        await mlBridge.predict({ task_id: taskId, context_json: {} });
        const baseline = db.prepare('SELECT prediction_json, model_version FROM ml_prediction_results WHERE task_id=?').get(taskId);
        assert.ok(baseline && baseline.model_version === 'm9-ok', '013: 正常预测必须落库（基线前提）');

        mlBridge.callMLService = async () => blockedPayload;
        let thrown = null;
        try {
          await mlBridge.predict({ task_id: taskId, context_json: {} });
        } catch (e) { thrown = e; }
        assert.ok(thrown, '013: 契约阻断必须抛异常，不得当成"预测出了空结果"返回');
        assert.strictEqual(thrown.code, 'ML_FEATURE_SCHEMA_DRIFT',
          `013: 阻断必须带专用错误码（实际 ${thrown && thrown.code}）——混进 ML_PREDICT_UNAVAILABLE 会被当成环境抖动重试`);
        assert.match(thrown.message, /契约/, '013: 阻断错误必须是人语');
        const after = db.prepare('SELECT prediction_json, model_version FROM ml_prediction_results WHERE task_id=?').get(taskId);
        assert.strictEqual(after.model_version, 'm9-ok',
          '013: 阻断绝不能落库——saveMLPrediction 是 INSERT OR REPLACE，会用空预测抹掉有效基线');
        assert.strictEqual(after.prediction_json, baseline.prediction_json, '013: 基线预测必须逐字未动');

        // 反事实复算入口同样不得把阻断当成空对照。
        let ephThrown = null;
        try {
          await mlBridge.predictEphemeral({ task_id: taskId, context_json: {} });
        } catch (e) { ephThrown = e; }
        assert.ok(ephThrown && ephThrown.code === 'ML_FEATURE_SCHEMA_DRIFT',
          '013: predictEphemeral 同样必须阻断，否则反事实对照会拿空结果宣称"无变化"');
      } finally {
        mlBridge.isHealthy = origHealthy;
        mlBridge.callMLService = origCall;
      }
      console.log('TC61-WINFEAT-013 通过：契约阻断在服务边界转异常、不落库、不覆盖有效基线');
    }

    console.log('\nV6.1 M9 JS 侧专项全部通过（TC61-WINFEAT-001～008、013）');
    process.exitCode = 0;
  } catch (err) {
    console.error('V6.1 M9 专项失败:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch { /* 忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode);
  }
});
