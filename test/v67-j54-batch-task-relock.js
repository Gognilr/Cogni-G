'use strict';
/**
 * V6.7 J54 · 生产批次走完一次全链结案后，必须还能在同一批次上开第二轮分析。
 *
 * 缺陷背景（2026-09-18 跑 J53 装机取证时撞到）：
 * `task_status='archived'`（业务**结案**）与 `is_archived`（**回收站**软删）是两件事，
 * 但被当成了一件：
 *  · 建任务去重看的是 `is_archived`；
 *  · 而任务中心把「移入回收站」写成 `st !== 'archived'` 才渲染 ⇒ 结案任务没有这个入口；
 *  · 服务层 `softArchiveTask` 其实只看 `is_archived`，从来没拒绝过结案任务——藏它的只有界面。
 * 三件事叠起来：**批次一旦走完全链结案，该批次上永远建不出第二个任务**。
 * 去重命中那个结案任务、解锁入口被藏、只剩已记账为缺陷的「彻底删除」（FK 裸错上屏）。
 *
 * 为什么这条压在 M8 主线上：QUALIFIED 要 11 个目标各 30 条已核验标签 = 330 条，
 * 而标签只能靠一次次「预测 → 化验回录」闭环攒。批次闭环一次就锁死 ⇒ 标签的唯一来源
 * 变成"不断有新批次"，首客现在总共只有 2 个已确认批次。
 *
 * 判据守**能力**：
 *  ① 在办任务仍然去重（双击重放不得建出第二个任务）——这条能力不许被本次修复弄丢；
 *  ② 结案任务不再参与去重：同一批次能建出**新**任务；
 *  ③ 回收站仍然解锁去重（原有出路不变）；
 *  ④ 结案任务在界面上**有**「移入回收站」入口（两个 archived 不许再混为一谈）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j54-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j54.db'));
    const db = database.getDatabase();
    const service = require(dist('services', 'production-batch-task-service')).productionBatchTaskService;
    const taskRepo = require(dist('repositories', 'task-repository')).taskRepository;

    const PROCESS = 'J54-PC';
    const BATCH = 'j54-batch';
    const userId = Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES ('j54','J54 工','x','admin')",
    ).run().lastInsertRowid);
    const WIN_START = '2026-06-01T00:00:00';
    const WIN_END = '2026-06-01T02:00:00';
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,start_time,end_time,locked_at,locked_by,created_at,updated_at)
      VALUES (?,?,'process','J54-0601','confirmed','A',?,?,?,'J54 管理员',?,?)`)
      .run(BATCH, PROCESS, WIN_START, WIN_END, now, now, now);
    // 建任务要能自动生成上下文：批次必须有已确认的过程时间窗 + 窗内历史库样本。
    db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES (1,?,?,?,?,'steady',0.95,?)`)
      .run(BATCH, PROCESS, WIN_START, WIN_END, now);
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,? ,0)")
      .run(PROCESS, 'J54 测试工艺');
    db.prepare(`INSERT OR REPLACE INTO field_dictionary (field_code,field_name,process_code,unit,field_category)
      VALUES ('j54_temp','J54 温度',?,'℃','process')`).run(PROCESS);
    const j54FileSha = crypto.createHash('sha256').update('j54.csv').digest('hex');
    const importBatchId = Number(db.prepare(
      'INSERT INTO historian_import_batches (file_name,file_sha256,imported_at,status,process_code) VALUES (?,?,?,?,?)',
    ).run('j54.csv', j54FileSha, now, 'processed', PROCESS).lastInsertRowid);
    require('./helpers/canonical-historian-fixture')(db, {
      batchId: importBatchId, processCode: PROCESS, fieldCode: 'j54_temp',
      readings: [{ sampledAt: WIN_START.slice(0, 19), value: 100 }],
    });
    // 建任务同事务冻结权威证据快照：血缘要同时证明值、单位、时间窗、批次与工艺。
    db.prepare(`INSERT INTO data_lineage_records
        (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status,
         quality_grade, quality_code, current_value_json, original_value_json, unit, timestamp,
         batch_id, import_batch_id, source_system, source_file_sha256, source_locator,
         source_declared_by, source_declared_at, created_at)
        VALUES (?,?,?,?,'OBSERVED','FILE','VERIFIED','A','GOOD',?,?,?,?,?,?,'historian',?,?,?,?,?)`)
      .run('j54-lin-1', 'import_batch', String(importBatchId), 'j54_temp',
        JSON.stringify(100), JSON.stringify(100), '℃', WIN_START,
        BATCH, importBatchId, j54FileSha, 'j54.csv!A1', 'J54 工', WIN_START, WIN_START);
    db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
                VALUES (?,?,?,?,'A','PASS',?)`).run('assess-' + BATCH, 'batch', BATCH, BATCH, WIN_START);

    // 建任务会同事务冻结权威证据快照，需要匹配生产作用域的业务职责授权。
    const governanceService = require(dist('services', 'governance-service')).governanceService;
    governanceService.grantAccess(
      { userId, name: 'J54 工', role: 'admin' }, userId, 'PROCESS_ENGINEER',
      {
        action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: BATCH,
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', BATCH),
      },
    );

    const create = () => service.create({
      batch_id: BATCH, creator_name: 'J54 工', creator_user_id: userId, creator_role: 'admin',
      responsible_user_id: userId, executor_user_id: userId,
    });
    const countTasks = () => Number(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks WHERE production_batch_id=?').get(BATCH).n);

    let passed = 0;

    // ── ① 在办任务仍然去重（这条能力不许被修复弄丢）─────────────────────────
    const first = create();
    const replay = create();
    assert.strictEqual(replay.task_id, first.task_id, '同批次同用途重试必须复用原任务（双击重放）');
    assert.strictEqual(countTasks(), 1, '重复点击不得产生第二个生产任务');
    passed += 1;

    // ── ② 结案任务不参与去重：同一批次能开第二轮 ────────────────────────────
    db.prepare("UPDATE analysis_tasks SET task_status='archived' WHERE id=?").run(first.task_id);
    const second = create();
    assert.notStrictEqual(second.task_id, first.task_id,
      '前一轮已结案（task_status=archived）时，同一批次必须能建出新任务——'
      + '否则批次闭环一次就锁死，M8 的 330 条已核验标签永远攒不出来');
    assert.strictEqual(countTasks(), 2, '第二轮应当是一条新任务，不是改写旧任务');
    assert.strictEqual(
      Number(db.prepare("SELECT is_archived FROM analysis_tasks WHERE id=?").get(first.task_id).is_archived || 0), 0,
      '结案任务不该被这次创建顺手塞进回收站——它是档案，原样留着');
    passed += 1;

    // ── ③ 回收站仍然解锁去重（原有出路不变）─────────────────────────────────
    const replay2 = create();
    assert.strictEqual(replay2.task_id, second.task_id, '第二轮在办时，重放仍然复用它');
    const archived = taskRepo.softArchiveTask(second.task_id);
    assert.strictEqual(archived.success, true, '在办任务移入回收站应当成功：' + JSON.stringify(archived));
    const third = create();
    assert.notStrictEqual(third.task_id, second.task_id, '移入回收站后必须能建出新任务（原有出路）');
    assert.strictEqual(countTasks(), 3);
    passed += 1;

    // ── ④ 结案任务在服务层与界面上都能进回收站（两个 archived 不许再混）──────
    db.prepare("UPDATE analysis_tasks SET task_status='archived' WHERE id=?").run(third.task_id);
    const archivedTerminal = taskRepo.softArchiveTask(third.task_id);
    assert.strictEqual(archivedTerminal.success, true,
      '服务层从来就允许结案任务进回收站（它只看 is_archived），实际：' + JSON.stringify(archivedTerminal));
    // ⚠ 锚点是**反馈中心**，不是任务中心：任务中心按设计只列「分析阶段」5 个状态
    //   （ANALYSIS_TASK_STATUSES），结案行在那张表上永远渲染不出来，改它等于改死代码。
    //   反馈中心的「已归档」Tab 固定查 task_status='archived'，是唯一看得到结案任务的地方。
    const taskCenter = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
    const analysisStatuses = (taskCenter.match(/var ANALYSIS_TASK_STATUSES = \[[\s\S]*?\];/) || [''])[0];
    assert.ok(analysisStatuses && !/'archived'/.test(analysisStatuses),
      '前提变了就要重挑锚点：任务中心一旦开始列结案任务，本条断言的落点必须跟着改。实际：' + analysisStatuses);
    const feedback = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-feedback-center.js'), 'utf8');
    const menuLine = feedback.split(/\r?\n/).find(line => line.includes("gwAction('fb.softArchive'"));
    assert.ok(menuLine, '反馈中心必须给出「移入回收站」入口');
    assert.ok(!/st\s*!==\s*'archived'\s*\?/.test(menuLine),
      '「移入回收站」不得再按 task_status 隐藏：结案(task_status) 与回收站(is_archived) 是两件事，'
      + '藏了它，结案任务在整个产品里就没有任何入口能进回收站。实际那一行：' + menuLine.trim().slice(0, 160));
    passed += 1;

    console.log('v67-j54-batch-task-relock: ' + passed + '/4 passed');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);
  }
});
