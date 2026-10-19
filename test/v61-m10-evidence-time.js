'use strict';

/* V6.1 M10 · 历史证据时间轴对齐专项（TC61-EVTIME-001～007）。
 *
 * 被测缺陷（本轮实测确认的源码事实，不是文档转述）：
 *   task-context-builder 的 buildEventTimeline 拿 `analysis_tasks.created_at` 当历史参考时间，
 *   取它 ±24h 的 process_events。稳态窗任务的数据可能是数周前的，任务今天才落库——
 *   查出来的是「今天前后的事件」，与这批数据毫无关系却被当作它的事件背景喂给模型。
 *
 * 判别力设计（吸取 M7/Q1 教训）：
 *   - 事件夹具刻意分三类：证据窗内、证据窗边缘（±24h 内）、任务创建时刻附近（离窗数月）。
 *     旧口径必然「取到第三类、漏掉前两类」，新口径必须完全相反。任一方向断反都会红。
 *   - 全部经真实服务入口：confirmWindows / productionBatchTaskService.create /
 *     processRepository.getTaskDetail + taskContextBuilder.build /
 *     processRepository.getFieldHistoricalPercentiles。不把被测逻辑抄进测试自证。
 *   - 「不得回落 created_at」是本专项的红线，用 004/005/006 三条从不同方向钉死。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

/** 本地朴素时间戳（与 historian 导入侧 toLocalIso 同形），供夹具构造。 */
function localNaive(ms, sep) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${sep || 'T'}`
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m10-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm10.db'));
    const db = database.getDatabase();

    const evidenceWindowMod = require(path.join(root, 'dist', 'services', 'task-evidence-window'));
    const { resolveTaskEvidenceWindow, expandEvidenceWindow } = evidenceWindowMod;
    const histSvc = require(path.join(root, 'dist', 'services', 'historian-import-service')).historianImportService;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
    const { eventRepository } = require(path.join(root, 'dist', 'repositories', 'event-repository'));
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));

    // ── TC61-EVTIME-001：v67 迁移产物与不变式 ────────────────────────────────
    {
      const cols = db.prepare("PRAGMA table_info(analysis_tasks)").all().map(c => c.name);
      for (const name of ['evidence_window_start', 'evidence_window_end', 'evidence_window_source']) {
        assert.ok(cols.includes(name), `001: analysis_tasks 必须有 ${name} 列`);
      }
      const idx = db.prepare("PRAGMA index_list(analysis_tasks)").all().map(r => r.name);
      assert.ok(idx.includes('idx_analysis_tasks_evidence_window'), '001: 证据窗索引必须在位');
      const head = db.pragma('user_version', { simple: true });
      assert.ok(head >= 67, `001: 迁移 head 必须 ≥ v67（实际 ${head}）`);
      // 反向脚本必须存在且真的摘得掉（v67 是纯加列包，反向不可行等于串行纪律断链）
      const mig = require(path.join(root, 'dist', 'main', 'db-migrations'));
      assert.ok(typeof mig.V67_REVERSE_SQL === 'string' && mig.V67_REVERSE_SQL.includes('evidence_window_start'),
        '001: 必须导出 V67_REVERSE_SQL 且覆盖三列');
      assert.ok(/DROP INDEX IF EXISTS idx_analysis_tasks_evidence_window[\s\S]*DROP COLUMN evidence_window_start/
        .test(mig.V67_REVERSE_SQL),
        '001: 反向必须先摘索引再摘列——SQLite 拒绝删被索引引用的列，顺序反了反向脚本直接失败');
      console.log('TC61-EVTIME-001 通过：v67 三列 + 索引 + 可执行反向脚本在位');
    }

    // ── 夹具：工艺、字段、稳态窗数据 ─────────────────────────────────────────
    // 证据窗刻意放在「三个月前」，任务在今天创建——这正是旧口径失效的真实形态。
    const DAY = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const winStartMs = nowMs - 90 * DAY;
    const winEndMs = winStartMs + 3 * 60 * 60 * 1000; // 3 小时窗
    const winStart = localNaive(winStartMs);
    const winEnd = localNaive(winEndMs);

    db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('M10-PC','M10 证据时间轴工艺')`).run();
    graphRepo.upsertField({ field_code: 'M10_TEMP', field_name: 'M10温度', unit: '℃', field_category: 'process' });
    graphRepo.upsertField({ field_code: 'M10_PRES', field_name: 'M10压力', unit: 'MPa', field_category: 'process' });
    db.prepare("UPDATE field_dictionary SET process_code='M10-PC' WHERE field_code IN ('M10_TEMP','M10_PRES')").run();
    // 把 M10_TEMP 绑到一个允许外发的图谱节点上：fillTaskFromWindowStats 按该绑定把
    // is_external_send 落到任务值，attachFieldStats 又只给可外发字段附历史统计包。
    // 不建这条绑定，007 的端到端半场就永远走不到（当初就是这样被漏掉的）。
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,x,y,process_code,is_active)
      VALUES ('M10-NODE-1','reactor','M10 反应器','R-M10',0,0,'M10-PC',1)`).run();
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id, field_code, is_external_send)
      VALUES ('M10-NODE-1','M10_TEMP',1)`).run();

    // ── TC61-EVTIME-002：稳态窗建任务落标准证据窗 ─────────────────────────────
    const stats = JSON.stringify({
      M10_TEMP: { mean: 520.5, std: 1.2, slope: 0, n: 30 },
      M10_PRES: { mean: 2.4, std: 0.05, slope: 0, n: 30 },
    });
    db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
      VALUES (NULL, ?, ?, ?, 'candidate', 'M10-PC')`).run(winStart, winEnd, stats);
    const ssWinId = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;

    const confirmRes = await histSvc.confirmWindows([ssWinId], 'task', { operatorName: 'M10测试' });
    assert.ok(Array.isArray(confirmRes.taskIds) && confirmRes.taskIds.length === 1,
      '002: 稳态窗确认为任务必须产出一个任务');
    const steadyTaskId = confirmRes.taskIds[0];

    {
      const row = db.prepare(`SELECT evidence_window_start s, evidence_window_end e, evidence_window_source src,
          created_at FROM analysis_tasks WHERE id=?`).get(steadyTaskId);
      assert.strictEqual(row.s, winStart, '002: 证据窗起点必须等于稳态窗起点');
      assert.strictEqual(row.e, winEnd, '002: 证据窗终点必须等于稳态窗终点');
      assert.strictEqual(row.src, 'steady_window', '002: 来源必须标为 steady_window');
      // 反面：证据窗绝不能等于（或近似等于）创建时间——那正是被替换掉的错误口径。
      assert.notStrictEqual(row.s.slice(0, 10), String(row.created_at).slice(0, 10),
        '002: 证据窗日期不得与任务创建日期相同，否则说明又落回了 created_at 口径');
      console.log(`TC61-EVTIME-002 通过：稳态窗任务 #${steadyTaskId} 证据窗 ${row.s} ~ ${row.e}`);
    }

    // ── TC61-EVTIME-003：生产批次建任务落所选过程窗（多窗，按置信度选） ────────
    const ts = localNaive(nowMs);
    const bWinStart = localNaive(winStartMs + 10 * DAY);
    const bWinEnd = localNaive(winStartMs + 10 * DAY + 4 * 60 * 60 * 1000);
    const decoyStart = localNaive(winStartMs + 40 * DAY);
    const decoyEnd = localNaive(winStartMs + 40 * DAY + 4 * 60 * 60 * 1000);

    db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
      VALUES ('M10-PB1','M10-B-001','M10-PC','process','confirmed',?,?)`).run(ts, ts);
    // 低置信度诱饵窗：prepare() 按 confidence DESC 选窗，落列必须是高置信度那个。
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,alignment_method,created_at)
      VALUES ('M10-W-LOW','M10-PB1','M10-PC',?,?,'steady',NULL,0.30,'manual',?)`).run(decoyStart, decoyEnd, ts);
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,alignment_method,created_at)
      VALUES ('M10-W-HIGH','M10-PB1','M10-PC',?,?,'steady',NULL,0.95,'manual',?)`).run(bWinStart, bWinEnd, ts);

    // prepare() 要求过程窗内有属于该工艺的真实测点，否则拒绝用空上下文伪造任务。
    // 测点经当前导入写口写入原值与字段时间键；退役投影表不再作为事实来源。
    const { ingestObservations } = require(path.join(root, 'dist', 'services', 'observation-ingestion-service'));
    const newReceipt = (name, sha) => {
      const id = Number(db.prepare(`INSERT INTO historian_import_batches
        (file_name, file_sha256, imported_at, status, row_count, imported_by, process_code, data_origin)
        VALUES (?, ?, ?, 'processed', 0, 'M10测试', 'M10-PC', 'IMPORTED')`).run(name, sha, ts).lastInsertRowid);
      db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
        VALUES (?,NULL,'IMPORT',?)`).run(id, ts);
      return id;
    };
    {
      const impId = newReceipt('m10-fixture.csv', 'a'.repeat(64));
      const rows = [];
      for (let i = 0; i < 12; i++) {
        const at = localNaive(winStartMs + 10 * DAY + i * 10 * 60 * 1000);
        rows.push({ fieldCode: 'M10_TEMP', sampledAt: at, value: 520 + i * 0.1 });
        rows.push({ fieldCode: 'M10_PRES', sampledAt: at, value: 2.4 + i * 0.01 });
      }
      db.transaction(() => ingestObservations(db, impId, rows))();
      // V6.4 O64-1/O64-3：真实导入路径在 ingestObservations 之后紧跟 recordAggregateFileLineage
      // （historian-import-service 同一处）。夹具只写观测而不登记血缘，窗口聚合值就没有可追溯
      // 上游，派生血缘只能落 UNVERIFIED、权威快照必被阻断。这里补齐的是夹具，不是放宽服务端。
      const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
      const lin = recordAggregateFileLineage({
        batchId: Number(impId), fileName: 'm10-fixture.csv', fileSha256: 'a'.repeat(64),
        sourceSystem: 'DCS_FILE_EXPORT', declaredBy: 'M10测试', declaredAt: ts,
        qualityCode: 'GOOD', qualityGrade: 'A',
        fields: [{ fieldCode: 'M10_TEMP', tag: 'TI-M10', firstTimestamp: bWinStart },
                 { fieldCode: 'M10_PRES', tag: 'PI-M10', firstTimestamp: bWinStart }],
      }, db);
      assert.strictEqual(lin.records, 2, `聚合血缘应登记 2 行：${JSON.stringify(lin.skipped)}`);
    }

    // R3 起建任务必须显式分派，且责任人/执行人须在该批次工艺的授权范围内。
    const addUser = (username, displayName, role) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at)
      VALUES (?,?,?,?,1,?)`).run(username, displayName, 'test-only-hash', role, ts).lastInsertRowid);
    const adminId = addUser('m10-admin', 'M10 管理员', 'admin');
    const opId = addUser('m10-op', 'M10 操作员', 'operator');
    db.prepare(`INSERT INTO user_access_scopes (user_id,process_code,granted_by_user_id,created_at)
      VALUES (?,?,?,?)`).run(opId, 'M10-PC', adminId, ts);
    // D1 起权威快照在同事务内自动发布，发布者身份要过 governance_acl_grants（fail-closed，
    // 无 admin 旁路），且必须是真实在用的用户——原夹具不传 creator_user_id（默认 0），
    // 落到 D1 之后就红在"用户不存在或已停用"。这是 §7 O64-2 登记的下游链路之一。
    // 批次起止时间：C1 要证明证据窗落在批次时间边界内，原夹具建批次时没写这两列。
    db.prepare(`UPDATE production_batches SET start_time=?,end_time=?,locked_at=?,locked_by=?,data_quality_grade='A'
      WHERE id='M10-PB1'`).run(bWinStart, bWinEnd, ts, 'M10 管理员');
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    governanceService.grantAccess(
      { userId: adminId, name: 'M10 管理员', role: 'admin' }, adminId, 'PROCESS_ENGINEER',
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'M10-PB1',
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', 'M10-PB1') },
    );

    const batchTask = productionBatchTaskService.create({
      batch_id: 'M10-PB1',
      creator_name: 'M10 管理员',
      creator_user_id: adminId,
      creator_role: 'admin',
      responsible_user_id: opId,
      executor_user_id: opId,
    });
    {
      const row = db.prepare(`SELECT evidence_window_start s, evidence_window_end e, evidence_window_source src
        FROM analysis_tasks WHERE id=?`).get(batchTask.task_id);
      assert.strictEqual(row.s, bWinStart, '003: 证据窗必须是 confidence 最高的那个过程窗，不是诱饵窗');
      assert.strictEqual(row.e, bWinEnd, '003: 证据窗终点必须与所选过程窗一致');
      assert.strictEqual(row.src, 'batch_process_window', '003: 来源必须标为 batch_process_window');
      assert.notStrictEqual(row.s, decoyStart, '003: 不得落到低置信度诱饵窗');
      console.log(`TC61-EVTIME-003 通过：生产批次任务 #${batchTask.task_id} 证据窗 ${row.s} ~ ${row.e}`);
    }

    // ── TC61-EVTIME-004：解析三级回退，且任何分支都不得回落 created_at ────────
    {
      // ① 列已落 → 直接读列
      const fromColumn = resolveTaskEvidenceWindow(steadyTaskId);
      assert.strictEqual(fromColumn.start, winStart, '004①: 列已落时必须直接返回列值');
      assert.strictEqual(fromColumn.derived, false, '004①: 列已落时 derived 必须为 false');

      // ② 清空列（模拟 v67 之前的存量任务）→ 必须仍能从稳态窗事实推导
      db.prepare(`UPDATE analysis_tasks SET evidence_window_start=NULL, evidence_window_end=NULL,
        evidence_window_source=NULL WHERE id=?`).run(steadyTaskId);
      const derivedSteady = resolveTaskEvidenceWindow(steadyTaskId);
      assert.strictEqual(derivedSteady.start, winStart, '004②: 列为空时必须从 steady_state_windows 推导');
      assert.strictEqual(derivedSteady.source, 'steady_window', '004②: 推导来源必须如实标注');
      assert.strictEqual(derivedSteady.derived, true, '004②: 推导结果必须标 derived=true');

      // ③ 清空批次任务的列 → 必须从批次过程窗按同一选窗规则推导
      db.prepare(`UPDATE analysis_tasks SET evidence_window_start=NULL, evidence_window_end=NULL,
        evidence_window_source=NULL WHERE id=?`).run(batchTask.task_id);
      const derivedBatch = resolveTaskEvidenceWindow(batchTask.task_id);
      assert.strictEqual(derivedBatch.start, bWinStart, '004③: 列为空时必须从 batch_process_windows 按同一规则推导');
      assert.strictEqual(derivedBatch.source, 'batch_process_window', '004③: 推导来源必须如实标注');

      // ④ 两条事实都没有的手工任务 → 必须如实返回「无窗」，绝不拿 created_at 顶替
      const manual = taskRepository.createTask({
        task_name: 'M10 手工任务（无证据窗）', task_type: 'current_optimization',
        task_source: 'manual_create', confidentiality_level: 'normal',
        target_summary: 'M10 无窗对照', creator_name: 'M10测试',
      });
      const none = resolveTaskEvidenceWindow(manual.id);
      assert.strictEqual(none.source, 'none', '004④: 无上游事实时必须返回 source=none');
      assert.strictEqual(none.start, null, '004④: 无窗时 start 必须为 null');
      assert.strictEqual(none.end, null, '004④: 无窗时 end 必须为 null');
      assert.strictEqual(expandEvidenceWindow(none, 1440), null, '004④: 无窗时不得扩出任何查询区间');

      // 源码红线：解析与事件时间线两处都不得再出现 created_at 作为参考时间。
      const ewSrc = fs.readFileSync(path.join(root, 'src', 'services', 'task-evidence-window.ts'), 'utf8');
      assert.ok(!/created_at/.test(ewSrc.replace(/^\s*\*.*$/gm, '').replace(/\/\/.*$/gm, '')),
        '004: 证据窗解析的可执行代码里不得出现 created_at（注释除外）');
      const tcbSrc = fs.readFileSync(path.join(root, 'src', 'services', 'task-context-builder.ts'), 'utf8');
      assert.ok(!/buildEventTimeline\([^)]*created_at/.test(tcbSrc),
        '004: buildEventTimeline 不得再接收 created_at 作为参考时间');

      // 复原列，供 005 使用真实写侧结果
      db.prepare(`UPDATE analysis_tasks SET evidence_window_start=?, evidence_window_end=?,
        evidence_window_source='steady_window' WHERE id=?`).run(winStart, winEnd, steadyTaskId);
      db.prepare(`UPDATE analysis_tasks SET evidence_window_start=?, evidence_window_end=?,
        evidence_window_source='batch_process_window' WHERE id=?`).run(bWinStart, bWinEnd, batchTask.task_id);
      global.__m10ManualTaskId = manual.id;
      console.log('TC61-EVTIME-004 通过：列→稳态窗→批次过程窗→无窗 四级解析正确，无 created_at 回落');
    }

    // ── TC61-EVTIME-005：事件时间线按证据窗取，不按创建时间取（核心判别力）────
    {
      // 三类事件：窗内 / 窗外但在 ±24h 边缘内 / 任务创建时刻附近（离窗 90 天）
      const inWindow = eventRepository.create({
        task_id: null, event_type: 'feed_change', severity: 'warning',
        started_at: localNaive(winStartMs + 60 * 60 * 1000), ended_at: null,
        affected_node_ids_json: null, description: 'M10 窗内事件', source: 'manual', created_by: 'M10测试',
      });
      const nearWindow = eventRepository.create({
        task_id: null, event_type: 'steam_adjust', severity: 'info',
        // 空格分隔形，专门覆盖 'T' 与空格混形的边界比较（'T'>' ' 会静默错筛）
        started_at: localNaive(winStartMs - 12 * 60 * 60 * 1000, ' '), ended_at: null,
        affected_node_ids_json: null, description: 'M10 窗前 12h 事件', source: 'manual', created_by: 'M10测试',
      });
      const farOutside = eventRepository.create({
        task_id: null, event_type: 'shutdown', severity: 'critical',
        started_at: localNaive(nowMs), ended_at: null,
        affected_node_ids_json: null, description: 'M10 任务创建时刻事件（离证据窗 90 天）',
        source: 'manual', created_by: 'M10测试',
      });
      assert.ok(inWindow && nearWindow && farOutside, '005: 三类事件夹具必须都写入成功');

      const detail = processRepository.getTaskDetail(steadyTaskId);
      assert.ok(detail, '005: 必须能取到稳态窗任务的六层明细');
      const pkg = taskContextBuilder.build(detail);
      const descs = (pkg.event_timeline.structured || []).map(e => e.description);

      assert.ok(descs.includes('M10 窗内事件'),
        '005: 证据窗内的事件必须进入时间线（旧的 created_at ±24h 口径必然漏掉它）');
      assert.ok(descs.includes('M10 窗前 12h 事件'),
        '005: 证据窗前 24h 内的事件必须进入时间线，且不受 T/空格混形影响');
      assert.ok(!descs.includes('M10 任务创建时刻事件（离证据窗 90 天）'),
        '005: 任务创建时刻附近、离证据窗 90 天的事件绝不能进入时间线——'
        + '它进来就说明参考时间仍是 created_at');
      console.log(`TC61-EVTIME-005 通过：时间线取到 ${descs.length} 条，全部落在证据窗 ±24h 内`);
    }

    // ── TC61-EVTIME-006：无证据窗时如实降级，不倒灌全装置事件 ────────────────
    {
      const manualId = global.__m10ManualTaskId;
      const detail = processRepository.getTaskDetail(manualId);
      assert.ok(detail, '006: 必须能取到手工任务明细');
      const pkg = taskContextBuilder.build(detail);
      const structured = pkg.event_timeline.structured || [];
      // 005 造的三条事件都是装置级（task_id=NULL）。无窗任务若还开着 includeDeviceLevel
      // 且不带时间边界，会把该装置有史以来的事件全倒进上下文——比错窗更糟。
      assert.strictEqual(structured.length, 0,
        '006: 无证据窗的任务不得倒灌装置级事件（应只取显式绑定到本任务的事件）');
      assert.ok(/未保存证据时间窗/.test(pkg.event_timeline.natural_language),
        '006: 无窗时必须如实说明范围受限，不能让空结果被读成「该时段无事件」');
      console.log('TC61-EVTIME-006 通过：无证据窗时只取绑定事件并如实声明范围');
    }

    // ── TC61-EVTIME-007：历史统计包按证据窗末截断，不用未来解释过去 ───────────
    {
      // 窗后再灌一批数值完全不同的样本（模拟这批数据之后才发生的运行）。
      const impId = newReceipt('m10-future.csv', 'b'.repeat(64));
      // 窗内 120 点（≈520），窗后 120 点（≈900）。分位数样本源要求 historian ≥100 点。
      const rows = [];
      for (let i = 0; i < 120; i++) {
        rows.push({ fieldCode: 'M10_TEMP', sampledAt: localNaive(winStartMs + i * 60 * 1000), value: 520 + (i % 5) * 0.1 });
      }
      for (let i = 0; i < 120; i++) {
        rows.push({ fieldCode: 'M10_TEMP', sampledAt: localNaive(nowMs - i * 60 * 1000), value: 900 + (i % 5) * 0.1 });
      }
      db.transaction(() => ingestObservations(db, impId, rows))();

      const unbounded = processRepository.getFieldHistoricalPercentiles('M10_TEMP');
      const bounded = processRepository.getFieldHistoricalPercentiles('M10_TEMP', winEnd);
      assert.ok(unbounded && bounded, '007: 两种口径都应有足够样本');
      assert.ok(unbounded.recent_mean > 800,
        '007: 不截断时 recent_mean 应被窗后的新数据主导（夹具前提自检，否则本用例无判别力）');
      assert.ok(bounded.recent_mean < 600,
        `007: 按证据窗末截断后 recent_mean 不得包含窗后数据（实际 ${bounded.recent_mean}）`);
      assert.ok(bounded.p90 < 600,
        `007: 截断后分位数同样不得被窗后数据抬高（实际 p90=${bounded.p90}）`);
      assert.ok(bounded.n < unbounded.n, '007: 截断后样本数必须减少');

      // 端到端：走 taskContextBuilder，证实截断真的接到了上下文包上（不只是仓储层能力）
      const detail = processRepository.getTaskDetail(steadyTaskId);
      const pkg = taskContextBuilder.build(detail);
      const hits = [];
      for (const area of pkg.layer3_process_dynamic || []) {
        for (const stage of area.stages || []) {
          for (const unit of stage.units || []) {
            for (const m of unit.metrics || []) {
              if (m.field_code === 'M10_TEMP' && m.hist) hits.push(m.hist);
            }
          }
        }
      }
      // 硬断言，不留「没找到就算过」的逃生分支：夹具已把 M10_TEMP 绑到可外发图谱节点，
      // 这里拿不到统计包本身就说明 asOf 没接到端到端链路上。
      assert.ok(hits.length > 0,
        '007: 上下文包内必须出现 M10_TEMP 的历史统计包，否则截断只停在仓储层、没接到上下文');
      for (const h of hits) {
        assert.ok(h.recent_mean < 600,
          `007: 上下文包内的历史统计必须已按证据窗截断（实际 recent_mean=${h.recent_mean}）`);
      }
      console.log(`TC61-EVTIME-007 通过：仓储层与上下文包（${hits.length} 处）均按证据窗末截断`);
    }

    database.closeDatabase();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 系统临时目录自行回收 */ }
    app.exit(0);
  } catch (error) {
    console.error('M10 专项失败:', error);
    try { if (database) database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(1);
  }
});
