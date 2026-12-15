'use strict';

/* V6.1 Q1 · 中断恢复与重复点击防护专项（TC61-RECOVER-001～006）。
 *
 * 设计原则（吸取 M7 教训）：
 *   - 每个 TC 调真实服务入口（importFile/confirm/createFromProductionBatch/pipeline.getState），
 *     不把服务逻辑抄到测试文件里自证；
 *   - 夹具只造前置条件（字段字典/映射/CSV 文件），不绕过服务直接 INSERT 操作目标表；
 *   - IPC 层在途守卫与幂等回放用源码级断言补充（不是唯一证据，服务级行为是主证据）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

/**
 * TC-006 的失败注入：指向一个不存在的来源档案 + 未审批的 mapping_revision。
 * 冻结步骤（在 writeImportReceipt 之后、写观测之前）会在事务内抛
 * MAPREV_REVISION_NOT_APPROVED，用来检验整事务回滚边界。
 */
function brokenPlan() {
  const ghost = '00000000-0000-4000-8000-000000000000';
  return {
    local_only: true,
    header_fingerprint_sha256: 'e'.repeat(64),
    source_profile: {
      profile_id: ghost, version: 1, process_code: 'Q1-PC',
      source_system_code: 'DCS-GHOST', source_system_name: '不存在的来源档案',
      current_mapping_revision: 99, header_fingerprint_sha256: 'e'.repeat(64),
    },
    source_profile_candidates: [],
    controlled_template: null,
    decisions: [{
      raw_tag: 'TI-Q1.PV', source_unit: null, method: 'APPROVED_PROFILE_EXACT',
      reason: { code: 'APPROVED_PROFILE_EXACT', message: '伪造的已审批映射' },
      evidence: [], candidates: [], disposition: 'AUTO_APPLY',
      applied_mapping: {
        field_code: 'Q1_TEMP', scale_factor: 1, offset_value: 0,
        source_unit: null, target_unit: null,
        profile_id: ghost, profile_version: 1, mapping_revision: 99,
        template_id: null, template_version: null,
      },
    }],
    summary: { total: 1, auto_apply: 1, needs_confirmation: 0, blocked: 0, disposition: 'AUTO_APPLY' },
  };
}

// 回调内多处 await（importFile / createFromProductionBatch），必须是 async。
app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-q1-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'q1.db'));
    // TC-002 会真的关库重开来验证"不依赖会话态"，句柄要能重新绑定。
    let db = database.getDatabase();

    // ── 源码级断言（IPC 守卫存在性，补充证据）────────────────────────────────
    const historianSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'historian.ts'), 'utf8');
    assert(/_inflightImports/.test(historianSrc), 'Q1：导入 IPC 必须有在途防重守卫');
    assert(/IMPORT_IN_FLIGHT/.test(historianSrc), 'Q1：在途防重必须返回 IMPORT_IN_FLIGHT 错误码');
    assert(/_inflightImports\.delete/.test(historianSrc), 'Q1：在途标记必须在 finally 清理');

    const batchLineageSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'batch-lineage.ts'), 'utf8');
    const confirmHandler = batchLineageSrc.split("ipcMain.handle('batchLineage:confirm'")[1]?.split('ipcMain.handle(')[0] || '';
    assert(/already_confirmed/.test(confirmHandler), 'Q1：确认 IPC 必须有幂等回放');
    assert(/locked_at/.test(confirmHandler), 'Q1：幂等回放必须查 locked_at');

    const pipelineSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-shell.js'), 'utf8');
    assert(/_nextIncompleteStep\(\)/.test(pipelineSrc), 'Q1：步骤恢复必须调用 _nextIncompleteStep');
    // 确认 _pickDefaultReceipt 和 _reloadState 都有自动展开
    assert(/_expandedStep = _nextIncompleteStep/.test(pipelineSrc), 'Q1：恢复时必须自动展开未完成步骤');

    // ── 夹具：字段字典 + 映射 + CSV 文件 ────────────────────────────────────
    const histSvc = require(path.join(root, 'dist', 'services', 'historian-import-service')).historianImportService;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('Q1-PC','Q1 恢复测试工艺')`).run();
    graphRepo.upsertField({ field_code: 'Q1_TEMP', field_name: 'Q1温度', unit: '℃', field_category: 'process' });
    graphRepo.upsertField({ field_code: 'Q1_PRES', field_name: 'Q1压力', unit: 'MPa', field_category: 'process' });
    // 建任务要求过程窗内存在**属于该工艺**的测点，否则拒绝用空上下文伪造任务。
    db.prepare("UPDATE field_dictionary SET process_code='Q1-PC' WHERE field_code IN ('Q1_TEMP','Q1_PRES')").run();
    histSvc.upsertMapping({ tag_name: 'TI-Q1.PV', field_code: 'Q1_TEMP' });
    histSvc.upsertMapping({ tag_name: 'PI-Q1.PV', field_code: 'Q1_PRES' });

    const csvPath = path.join(dir, 'q1_test.csv');
    const lines = ['time,TI-Q1.PV,PI-Q1.PV'];
    for (let i = 0; i < 10; i++) {
      const mm = String(i * 5).padStart(2, '0');
      lines.push(`2026-01-01 08:${mm}:00,${100 + i},${2 + i * 0.1}`);
    }
    fs.writeFileSync(csvPath, lines.join('\r\n'), 'utf8');

    // ── TC61-RECOVER-001：导入后 pipeline.getState 返回正确步骤状态 ──────────
    const report = await histSvc.importFile({ filePath: csvPath, layout: 'wide', operatorName: 'Q1测试' });
    assert.ok(report.batchId, '001: 导入必须返回 batchId');
    // 调真实服务入口 pipelineStateService.getState（没有 pipeline_step_states 这张表——
    // 六步状态是从事实**推导**出来的，这正是"刷新/重启后可从事实恢复"的实现基础）。
    const { pipelineStateService } = require(path.join(root, 'dist', 'services', 'pipeline-state-service'));
    const state = pipelineStateService.getState(report.batchId);
    assert.strictEqual(state.receipt.batchId, report.batchId, '001: getState 必须返回该回执');
    assert.strictEqual(state.steps.length, 6, '001: 六步流水线状态必须齐备');
    assert.ok(state.steps.every(s => typeof s.status === 'string' && s.status.length > 0),
      '001: 每一步都必须有明确状态，不得留空');
    assert.deepStrictEqual(state.steps.map(s => s.step),
      ['source', 'template', 'mapping', 'quality', 'steady_state', 'batch_assembly'],
      '001: 六步顺序与步骤码必须稳定（渲染层按此顺序恢复展开位置）');
    // 已导入 → 映射步骤必须已完成（该步状态由映射事实推导，非会话态）
    const mappingStep = state.steps.find(s => s.step === 'mapping');
    assert.strictEqual(mappingStep.status, 'COMPLETED', '001: 已成功导入的回执，映射步骤应为已完成');
    console.log('TC61-RECOVER-001 通过：六步状态由事实推导，getState 可完整恢复');

    // ── TC61-RECOVER-002：真实关库重开后恢复结果逐字节一致（不依赖任何会话态）──
    // 恢复链是 _ensureReceipts → historian.listBatches，和 _pickDefaultReceipt/_reloadState
    // → pipeline.getState，两者都只读 DB 事实。这里**真的把库关掉再打开**（模拟关应用重启），
    // 而不是在同一个连接上再查一次 SQL——后者证明不了"不依赖会话态"，只证明 SQLite 能读表。
    const beforeReceipts = JSON.stringify(histSvc.listBatches());
    const beforeState = JSON.stringify(pipelineStateService.getState(report.batchId));
    // pipeline-shell 的 _nextIncompleteStep：按固定顺序取第一个非 COMPLETED 步骤。
    const STEP_ORDER = ['source', 'template', 'mapping', 'quality', 'steady_state', 'batch_assembly'];
    const nextIncomplete = s => {
      for (const code of STEP_ORDER) {
        const hit = s.steps.find(x => x.step === code);
        if (hit && hit.status !== 'COMPLETED') return hit.step;
      }
      return null;
    };
    const beforeStep = nextIncomplete(JSON.parse(beforeState));

    database.closeDatabase();
    database.initDatabase(path.join(dir, 'q1.db'));
    db = database.getDatabase();

    const afterReceipts = JSON.stringify(histSvc.listBatches());
    const afterState = JSON.stringify(pipelineStateService.getState(report.batchId));
    assert.strictEqual(afterReceipts, beforeReceipts, '002: 重启后回执列表必须与重启前完全一致');
    assert.strictEqual(afterState, beforeState, '002: 重启后六步状态必须与重启前完全一致');
    assert.strictEqual(nextIncomplete(JSON.parse(afterState)), beforeStep,
      '002: 重启后自动展开的步骤必须与重启前一致（_expandedStep 可从事实重建）');
    assert.ok(beforeStep !== null, '002: 该回执尚未走完六步，应当有一个待办步骤可供展开');
    console.log(`TC61-RECOVER-002 通过：关库重开后回执/六步状态/待展开步骤(${beforeStep})完全一致`);

    // ── TC61-RECOVER-003：重复点击导入只产生一个结果（SHA 去重）────────────
    let dupErr = null;
    try {
      await histSvc.importFile({ filePath: csvPath, layout: 'wide', operatorName: 'Q1测试' });
    } catch (e) {
      dupErr = e;
    }
    assert.ok(dupErr, '003: 重复导入同一文件必须抛错');
    assert(/已于.*导入|SHA|duplicate|UNIQUE/.test(dupErr.message), '003: 错误信息必须指示重复导入');
    // 验证只有一条回执（不会重复入库）
    const receiptCount = db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_sha256 = ?')
      .get(report.fileSha256 ?? '').n;
    // fileSha256 可能在 report 上无字段，退查文件名
    const fileNameCount = db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_name = ?')
      .get(path.basename(csvPath)).n;
    assert.strictEqual(fileNameCount, 1, '003: 同一文件只能产生一个回执');
    console.log('TC61-RECOVER-003 通过：重复导入被 SHA 去重，只产生一个回执');

    // ── TC61-RECOVER-004：重复点击确认只产生一个结果（locked_at 幂等）───────
    // 创建生产批次草稿 → 确认 → 再确认 → 第二次应被 locked_at 挡住
    const batchLineageSvc = require(path.join(root, 'dist', 'services', 'batch-lineage-service')).batchLineageService;
    // 夹具必须造齐 confirm 的全部前置：生产批次草稿、原料批次及其对齐关联、
    // 稳态窗（window_id 是 INTEGER PRIMARY KEY，不能塞字符串）、工艺窗。
    // 注意 confirm 的 process_window_id 指的是 batch_process_windows.id（TEXT），
    // 不是 steady_state_windows.window_id（INTEGER）——两者是不同实体，不能混用同一个值。
    const ts = '2026-01-01T00:00:00';
    // 起止时间不可省：C1 要用它证明证据窗落在批次时间边界内（原夹具没写这两列）。
    db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, start_time, end_time, created_at, updated_at)
      VALUES ('Q1-PB1', 'Q1-B-001', 'Q1-PC', 'process', 'draft', '2026-01-01T08:00:00', '2026-01-01T08:45:00', ?, ?)`).run(ts, ts);
    db.prepare(`INSERT INTO material_lots (id, material_code, material_name, created_at)
      VALUES ('Q1-ML1', 'MC-Q1', 'Q1 原料', ?)`).run(ts);
    db.prepare(`INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, created_at)
      VALUES ('Q1-PB1', 'Q1-ML1', 'input', ?)`).run(ts);
    db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
      VALUES (?, '2026-01-01T08:00:00', '2026-01-01T08:45:00', '{}', 'confirmed', 'Q1-PC')`).run(report.batchId);
    const ssWinId = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;
    db.prepare(`INSERT INTO batch_process_windows
      (id, batch_id, process_code, window_start, window_end, window_type, steady_state_window_id, confidence, alignment_method, created_at)
      VALUES ('Q1-W1', 'Q1-PB1', 'Q1-PC', '2026-01-01T08:00:00', '2026-01-01T08:45:00', 'steady', ?, 0.9, 'manual', ?)`)
      .run(ssWinId, ts);

    // 第一次确认必须成功。此处不再用 try/catch 吞掉失败后打印"跳过"——
    // 那样这条用例无论防重是否生效都会通过，等于没测。
    batchLineageSvc.confirm({
      batch_id: 'Q1-PB1',
      process_window_id: 'Q1-W1',
      material_lot_ids: ['Q1-ML1'],
      confidence: 0.9,
      note: 'Q1 测试确认',
    }, 'Q1测试员');
    const confirmed = db.prepare('SELECT locked_at FROM production_batches WHERE id = ?').get('Q1-PB1');
    assert.ok(confirmed && confirmed.locked_at, '004: 首次确认必须写入 locked_at');

    // 第二次确认（模拟重复点击）→ 服务层必须抛"已确认锁定"
    let confirmErr = null;
    try {
      batchLineageSvc.confirm({
        batch_id: 'Q1-PB1',
        process_window_id: 'Q1-W1',
        material_lot_ids: ['Q1-ML1'],
        confidence: 0.9,
        note: 'Q1 重复确认',
      }, 'Q1测试员');
    } catch (e) {
      confirmErr = e;
    }
    assert.ok(confirmErr, '004: 重复确认必须抛错');
    assert(/已确认|locked|锁定/.test(confirmErr.message), '004: 错误信息必须指示已锁定');
    // IPC 层幂等回放的**顺序**是安全要求：必须在能力令牌校验之后，
    // 否则未持令牌者也能经该出口读到确认状态与质量等级。
    const blIdx = batchLineageSrc.indexOf('already_confirmed');
    const authIdx = batchLineageSrc.indexOf('const auth = editable(token);');
    assert.ok(authIdx > 0 && blIdx > authIdx,
      '004: 幂等回放必须位于 editable(token) 鉴权之后，不得成为绕过能力令牌的读出口');
    console.log('TC61-RECOVER-004 通过：重复确认被 locked_at 阻断，IPC 幂等回放位于鉴权之后');

    // ── TC61-RECOVER-005：重复点击建任务只产生一个结果（业务去重）──────────
    // 真实入口是 productionBatchTaskService.create（同步），要求显式责任人/执行人；
    // 任务落在 analysis_tasks（没有 production_batch_tasks 这张表）。
    const taskSvc = require(path.join(root, 'dist', 'services', 'production-batch-task-service')).productionBatchTaskService;
    db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
      VALUES (901, 'q1_admin', 'Q1 管理员', 'x', 'admin', 1)`).run();
    // V6.4 O64-3 收口时补：D1 之后建任务会同事务发布权威快照，发布者身份要过
    // `governance_acl_grants`（fail-closed，无 admin 旁路）。这是 §7 O64-2 登记的
    // "授予路径已补、各下游链路未逐条验证"里的又一条。走真实 grantAccess，不直插表。
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    governanceService.grantAccess(
      { userId: 901, name: 'Q1 管理员', role: 'admin' }, 901, 'PROCESS_ENGINEER',
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'Q1-PB1',
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', 'Q1-PB1') },
    );
    const taskInput = {
      batch_id: 'Q1-PB1',
      task_name: 'Q1 测试任务',
      target_summary: '测试目标',
      idempotency_key: 'q1-test-key-001',
      creator_name: 'Q1测试员',
      creator_user_id: 901,
      responsible_user_id: 901,
      executor_user_id: 901,
    };
    const result1 = taskSvc.create(taskInput);
    assert.ok(result1.task_id, '005: 第一次建任务必须返回 task_id');
    assert.strictEqual(result1.reused, false, '005: 首次建任务不应标记为复用');
    // 重复点击：必须复用同一任务，不得写第二条
    const result2 = taskSvc.create(taskInput);
    assert.strictEqual(result2.reused, true, '005: 重复建任务必须返回 reused');
    assert.strictEqual(result2.task_id, result1.task_id, '005: 重复建任务必须返回同一 task_id');
    const taskCount = db.prepare('SELECT COUNT(*) n FROM analysis_tasks WHERE production_batch_id = ?').get('Q1-PB1').n;
    assert.strictEqual(taskCount, 1, '005: 同一生产批次只能有一个当前优化任务');
    console.log('TC61-RECOVER-005 通过：重复建任务被服务端去重，只产生一个任务');

    // ── TC61-RECOVER-006：中断/超时后重试安全 = 失败的导入不留任何残留 ──────
    // "重试安全"的真正含义不是"换个文件也能导"（那与重试无关），而是：
    //   ① 第一次已提交 → 重试被 SHA 去重挡住（TC-003 已证）；
    //   ② 第一次中途失败 → **必须整事务回滚，不留半截回执/样本/观测**，
    //      否则重试会撞上残留回执或叠加出重复数据。②此前无任何用例覆盖。
    // 注入真实的事务中途失败：用未审批的映射 revision，冻结步骤会在事务内抛错，
    // 而该步骤发生在 writeImportReceipt **之后**——正好检验回滚边界。
    const csvPath2 = path.join(dir, 'q1_test2.csv');
    fs.writeFileSync(csvPath2, lines.join('\r\n').replace(/2026-01-01/g, '2026-02-01'), 'utf8');
    const crypto = require('crypto');
    const sha2 = crypto.createHash('sha256').update(fs.readFileSync(csvPath2)).digest('hex');
    const receiptsBefore = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
    const samplesBefore = db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n;
    const obsBefore = db.prepare('SELECT COUNT(*) n FROM historian_observations').get().n;

    let midFailErr = null;
    try {
      await histSvc.importFile({
        filePath: csvPath2, layout: 'wide', operatorName: 'Q1测试',
        mappingPlan: brokenPlan(),   // mapping_revision 未审批 → 冻结步骤在事务内抛错
      });
    } catch (e) { midFailErr = e; }
    assert.ok(midFailErr, '006: 注入的中途失败必须真的抛错（否则本用例不具判别力）');

    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, receiptsBefore,
      '006: 导入中途失败后不得残留回执行');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n, samplesBefore,
      '006: 导入中途失败后不得残留规范观测来源');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observations').get().n, obsBefore,
      '006: 导入中途失败后不得残留 canonical 观测');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_sha256=?').get(sha2).n, 0,
      '006: 失败文件的 SHA 不得被登记，否则重试会被误判为"已导入"而永久卡死');

    // 重试：同一文件用正常映射计划必须成功（证明失败没有污染重试路径）
    const report2 = await histSvc.importFile({ filePath: csvPath2, layout: 'wide', operatorName: 'Q1测试' });
    assert.ok(report2.batchId, '006: 中途失败后重试同一文件必须成功');
    assert.notStrictEqual(report2.batchId, report.batchId, '006: 重试产生的是新回执');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_sha256=?').get(sha2).n, 1,
      '006: 重试后该文件只应有一个回执');
    console.log('TC61-RECOVER-006 通过：中途失败整事务回滚无残留，重试同一文件成功且不重复');

    database.closeDatabase();
    // 清理尽力而为：Windows 上导入暂存库句柄可能尚未释放，
    // ENOTEMPTY 不代表任何断言失败，不能让它把退出码顶成非 0。
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 系统临时目录自行回收 */ }
    app.exit(0);
  } catch (error) {
    console.error('Q1 专项失败:', error);
    try { if (database) database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(1);
  }
});
