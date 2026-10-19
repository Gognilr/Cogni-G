'use strict';

/**
 * V6.3 S4 · TC63-SCOPE-GRANT
 *
 * 先以真实 IPC 复现"非 admin 用户在生产批次上恒被拒绝，且产品内无任何授权入口"
 * （红），再证明具名 accessScope:* IPC 可授予/回收范围，授予后该用户能完成生产
 * 批次旅程（列表 + 从批次建任务/责任人指派），回收后立即失效；越权写入、伪造
 * actor、字典外自由文本、审计故障注入、admin 直通记账均从真实 IPC/服务层验证，
 * 不使用测试夹具直插 user_access_scopes 来"证明"已修。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');
const seedCanonicalHistorianFixture = require('./helpers/canonical-historian-fixture');

function codeOf(result) {
  return result && result.errorCode;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s4-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's4.db'));
    const db = database.getDatabase();
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const originalWriteAudit = auditRepository.writeAuditLog;

    const now = '2026-08-03T00:00:00.000Z';
    const addUser = (username, displayName, role) => {
      const result = db.prepare(`INSERT INTO users
        (username,display_name,password_hash,role,is_active,created_at)
        VALUES (?,?,?,?,1,?)`).run(username, displayName, 'test-only-hash', role, now);
      return Number(result.lastInsertRowid);
    };
    const adminId = addUser('s4-admin', 'S4 管理员', 'admin');
    const operatorId = addUser('s4-operator', 'S4 操作员', 'operator');

    // 生产批次夹具（业务数据本身，不是被审计的 user_access_scopes 写入路径）。
    // locked_by 不可省：批次确认是具名行为，窗口聚合值的派生血缘以"谁确认锁定了这个批次"
    // 为核验凭据（V6.4 O64-1/O64-3）。
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,locked_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      's4-batch', 'S4-PC', 'process', 'S4-001',
      '2026-08-01T00:00:00', '2026-08-01T02:00:00', 'confirmed', 'A', now, 'S4 管理员', now, now,
    );
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      's4-window', 's4-batch', 'S4-PC', '2026-08-01T00:00:00', '2026-08-01T02:00:00', 'steady', 0.95, now,
    );
    db.prepare('INSERT INTO historian_import_batches (file_name,file_sha256,imported_at,status) VALUES (?,?,?,?)')
      .run('s4.csv', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', now, 'processed');
    const importBatchId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    // 单位不可省：C1 要求任务事实与血缘的单位都非空且相等。
    db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code,unit) VALUES (?,?,?,?)')
      .run('s4_temp', 'S4 温度', 'S4-PC', '℃');
    // 回执聚合血缘走真实登记服务：现场数据一定经导入回执进来，夹具直写样本会让窗口聚合值
    // 没有可追溯上游，派生血缘只能落 UNVERIFIED（V6.4 O64-1/O64-3）。
    require(path.join(root, 'dist', 'services', 'import-receipt-service')).recordAggregateFileLineage({
      batchId: importBatchId, fileName: 's4.csv', fileSha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sourceSystem: 'DCS_FILE_EXPORT',
      declaredBy: 'S4 管理员', declaredAt: now, qualityCode: 'GOOD', qualityGrade: 'A',
      fields: [{ fieldCode: 's4_temp', tag: 'TI-S4', firstTimestamp: '2026-08-01T00:30:00.000Z' }],
    }, db);
    // 需要有一个已存在的历史 plant_code/unit_code 字典事实，才能证明字典校验拒绝字典外自由文本。
    db.prepare('UPDATE production_batches SET plant_code=?,unit_code=? WHERE id=?').run('S4-PLANT-A', 'S4-UNIT-A', 's4-batch');

    // 工艺定义：accessScope:listDictionary 的工艺选项来自 graph_repository.listProcesses()
    // → process_defs 表；这是工艺字典本身的夹具，不是被审计的 user_access_scopes 写入路径。
    db.prepare(`INSERT INTO process_defs (process_code,process_name,sort_order,is_builtin,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).run('S4-PC', 'S4 测试工艺', 0, 0, now, now);
    seedCanonicalHistorianFixture(db, { batchId: importBatchId, processCode: 'S4-PC', fieldCode: 's4_temp',
      readings: [{ sampledAt: '2026-08-01T00:30:00', value: 100 }] });

    // 捕获真实 IPC handler：只信 ipcMain.handle 注册的处理函数，不直调 service。
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `重复注册 handler: ${channel}`);
      handlers.set(channel, handler);
    };
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'access-scope')).registerAccessScopeHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'batch-lineage')).registerBatchLineageHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'task')).registerTaskHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };

    const admin = { id: adminId, username: 's4-admin', display_name: 'S4 管理员', role: 'admin' };
    const operator = { id: operatorId, username: 's4-operator', display_name: 'S4 操作员', role: 'operator' };

    // ── 红：真实 IPC 复现「非 admin 恒被拒绝且无授权入口」──────────────────
    context.setCurrentUser(operator);
    const redList = await invoke('batchLineage:list');
    assert.strictEqual(redList.ok, true);
    assert.deepStrictEqual(redList.data, [], 'S4_RED_NO_SCOPE_LIST_EMPTY：无 scope 的 operator 必须看不到任何生产批次');

    const redCard = await invoke('batchLineage:card', 's4-batch');
    assert.strictEqual(redCard.ok, false);
    assert.strictEqual(redCard.errorCode, 'ENTITY_ACCESS_DENIED', 'S4_RED_NO_SCOPE_CARD_DENIED');

    const redCreate = await invoke('task:createFromProductionBatch', {
      batch_id: 's4-batch', responsible_user_id: operatorId, executor_user_id: operatorId,
    });
    assert.strictEqual(redCreate.ok, false, 'S4_RED_NO_SCOPE_CREATE_DENIED');
    // task:createFromProductionBatch 把所有异常统一折成 PRODUCTION_BATCH_TASK_CREATE_FAILED，
    // 但底层仍是 ctx.assertEntityAccess() 的 scope fail-closed 拒绝；用消息文本核实拒绝来源。
    assert.match(String(redCreate.errorMsg || ''), /无权访问/, 'S4_RED_NO_SCOPE_CREATE_DENIED_REASON');
    // 全新库自带一条与本次批次无关的演示种子任务（production_batch_id=NULL）；
    // 只断言"没有为 s4-batch 新建任务"，不假设 analysis_tasks 总数为 0。
    assert.strictEqual(
      Number(db.prepare("SELECT COUNT(*) AS n FROM analysis_tasks WHERE production_batch_id='s4-batch'").get().n),
      0,
    );

    // 「产品内无任何授权入口」：operator 自己也不能通过 accessScope:grant 自服务授权。
    const selfGrantDenied = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: null, unitCode: null, processCode: 'S4-PC',
    });
    assert.strictEqual(selfGrantDenied.ok, false);
    assert.strictEqual(selfGrantDenied.errorCode, 'UNAUTHORIZED', 'S4_RED_NO_SELF_SERVICE_GRANT');
    assert.strictEqual(
      Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 0,
      'operator 的自授权尝试不得留下任何 scope 行',
    );

    // ── 字典外自由文本必须被服务端拒绝，不只是 UI 约束 ──────────────────
    context.setCurrentUser(admin);
    const dict = await invoke('accessScope:listDictionary');
    assert.strictEqual(dict.ok, true);
    assert(dict.data.processes.some(p => p.code === 'S4-PC'), '工艺字典必须来自 graph_repository.listProcesses()');
    assert(dict.data.plants.includes('S4-PLANT-A'), '厂区字典必须来自业务表已出现的真实历史编码');
    assert(dict.data.units.includes('S4-UNIT-A'), '装置字典必须来自业务表已出现的真实历史编码');

    const freeTextRejected = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: 'HAND-TYPED-NOT-IN-DICT', unitCode: null, processCode: null,
    });
    assert.strictEqual(freeTextRejected.ok, false);
    assert.strictEqual(freeTextRejected.errorCode, 'INVALID_PARAM', 'S4_DICT_ONLY_PLANT_CODE');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 0);

    const emptyScopeRejected = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: null, unitCode: null, processCode: null,
    });
    assert.strictEqual(emptyScopeRejected.ok, false);
    assert.strictEqual(emptyScopeRejected.errorCode, 'INVALID_PARAM', 'S4_GRANT_REQUIRES_AT_LEAST_ONE_DIMENSION');

    // ── 审计故障注入：审计写失败不得留下授权记录（grant 与 audit 同事务）──────
    auditRepository.writeAuditLog = () => { throw new Error('injected grant audit fault'); };
    const grantAuditFault = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: null, unitCode: null, processCode: 'S4-PC',
    });
    assert.strictEqual(grantAuditFault.ok, false);
    assert.strictEqual(codeOf(grantAuditFault), 'AUDIT_UNAVAILABLE', 'S4_GRANT_AUDIT_FAULT_ROLLBACK');
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(
      Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 0,
      '审计写失败必须回滚 scope 插入，不得留下授权记录',
    );

    // ── 绿：admin 通过具名 IPC 真正授予（真实 IPC，非夹具直插）──────────────
    const granted = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: null, unitCode: null, processCode: 'S4-PC',
    });
    assert.strictEqual(granted.ok, true);
    const scopeId = granted.data.scope_id;
    assert.strictEqual(
      Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ACCESS_SCOPE_GRANTED'").get().n),
      1, '授予必须留下正式审计',
    );
    // 伪造 actor：渲染进程无法传入 grantedBy，写入的 granted_by_user_id 必须只取主进程会话。
    assert.strictEqual(
      db.prepare('SELECT granted_by_user_id FROM user_access_scopes WHERE scope_id=?').get(scopeId).granted_by_user_id,
      adminId, 'S4_ACTOR_SERVER_DERIVED_ONLY',
    );

    // 重复授予同一范围必须稳定拒绝，不产生第二行。
    const duplicateGrant = await invoke('accessScope:grant', {
      userId: operatorId, plantCode: null, unitCode: null, processCode: 'S4-PC',
    });
    assert.strictEqual(duplicateGrant.ok, false);
    assert.strictEqual(duplicateGrant.errorCode, 'ALREADY_EXISTS');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 1);

    // ── 授予后：真实 IPC 完整旅程——列表可见、卡片可读、从批次建任务可成功 ──
    context.setCurrentUser(operator);
    const greenList = await invoke('batchLineage:list');
    assert.strictEqual(greenList.ok, true);
    assert.deepStrictEqual(greenList.data.map(row => row.id), ['s4-batch'], 'S4_GREEN_SCOPE_LIST_VISIBLE');

    const greenCard = await invoke('batchLineage:card', 's4-batch');
    assert.strictEqual(greenCard.ok, true, 'S4_GREEN_SCOPE_CARD_READABLE');

    // V6.4 O64-3 收口时补：`user_access_scopes`（工艺作用域）与 `governance_acl_grants`
    // （业务职责）是两层，D1 起建任务会同事务发布权威快照，发布者必须两层都有。
    // 本夹具只授了前者，于是绿点被 fail-closed 挡住——§7 O64-2 的下游链路之一。
    // 用 admin 走真实 grantAccess 授予，负向用例（越作用域批次）不受影响。
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    governanceService.grantAccess(
      { userId: adminId, name: 'S4 管理员', role: 'admin' }, operatorId, 'PROCESS_ENGINEER',
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 's4-batch',
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', 's4-batch') },
    );

    const greenCreate = await invoke('task:createFromProductionBatch', {
      batch_id: 's4-batch', responsible_user_id: operatorId, executor_user_id: operatorId,
    });
    assert.strictEqual(greenCreate.ok, true,
      `S4_GREEN_SCOPE_CREATE_AND_ASSIGN_SUCCEEDS：${JSON.stringify(greenCreate)}`);
    assert.strictEqual(greenCreate.data.responsible_user_id, operatorId);
    assert.strictEqual(greenCreate.data.executor_user_id, operatorId);

    // 越范围写入：另一工艺的批次仍必须被拒绝（scope 不是"登录即放行"）。
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,status,created_at,updated_at)
      VALUES ('s4-other-batch','S4-OTHER-PC','process','S4-OTHER',?,?,?)`).run('confirmed', now, now);
    const outOfScopeCard = await invoke('batchLineage:card', 's4-other-batch');
    assert.strictEqual(outOfScopeCard.ok, false);
    assert.strictEqual(outOfScopeCard.errorCode, 'ENTITY_ACCESS_DENIED', 'S4_OUT_OF_SCOPE_WRITE_STILL_DENIED');

    // ── 回收：审计故障注入必须回滚删除（回收与审计同事务）──────────────────
    context.setCurrentUser(admin);
    auditRepository.writeAuditLog = () => { throw new Error('injected revoke audit fault'); };
    const revokeAuditFault = await invoke('accessScope:revoke', scopeId);
    assert.strictEqual(revokeAuditFault.ok, false);
    assert.strictEqual(codeOf(revokeAuditFault), 'AUDIT_UNAVAILABLE', 'S4_REVOKE_AUDIT_FAULT_ROLLBACK');
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 1,
      '审计写失败必须回滚回收，scope 行必须仍然存在');

    // ── 回收后立即生效：真实 IPC 立刻重新拒绝，不存在任何缓存/延迟 ──────────
    const revoked = await invoke('accessScope:revoke', scopeId);
    assert.strictEqual(revoked.ok, true);
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes').get().n), 0);
    assert.strictEqual(
      Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ACCESS_SCOPE_REVOKED'").get().n),
      1,
    );

    context.setCurrentUser(operator);
    const afterRevokeList = await invoke('batchLineage:list');
    assert.deepStrictEqual(afterRevokeList.data, [], 'S4_REVOKE_TAKES_EFFECT_IMMEDIATELY_LIST');
    const afterRevokeCreate = await invoke('task:createFromProductionBatch', {
      batch_id: 's4-batch', responsible_user_id: operatorId, executor_user_id: operatorId,
    });
    assert.strictEqual(afterRevokeCreate.ok, false,
      'S4_REVOKE_TAKES_EFFECT_IMMEDIATELY_CREATE：即便已有历史任务，重新执行也必须重新过 scope 门');
    assert.match(String(afterRevokeCreate.errorMsg || ''), /无权访问/, 'S4_REVOKE_TAKES_EFFECT_IMMEDIATELY_CREATE_REASON');

    // ── revoke 对不存在的 scope 必须稳定 NOT_FOUND，不写审计 ──────────────
    const auditCountBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n);
    context.setCurrentUser(admin);
    const revokeMissing = await invoke('accessScope:revoke', 999999);
    assert.strictEqual(revokeMissing.ok, false);
    assert.strictEqual(revokeMissing.errorCode, 'NOT_FOUND');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n), auditCountBefore);

    // ── admin 全域直通：admin 本身无 scope 行也必须能通过范围判定，
    //    且 S4 记账须留痕（entity-access-guard.ts 的 assertProductionBatchScopeAccess）。
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM user_access_scopes WHERE user_id=?').get(adminId).n), 0);
    const { productionBatchAccessService } = require(path.join(root, 'dist', 'services', 'production-batch-access-service'));
    productionBatchAccessService.assertCreate(admin, { plant_code: null, unit_code: null, process_code: 'S4-PC' });
    assert.strictEqual(
      Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='production_batch_scope_admin_bypass'").get().n),
      1, 'S4_ADMIN_BYPASS_IS_ACCOUNTED：admin 未持有显式 scope 时的直通必须留痕',
    );

    // ── O-2：assertEntityAccess 通用 admin 早退分支同样必须记账 ───────────
    //    判据与 S4 一致：只有非 admin 路径本来就不会放行时才算真正吃到直通。
    const guard = require(path.join(root, 'dist', 'main', 'entity-access-guard'));
    guard.__resetAdminBypassAuditWindow();
    const bypassCount = () => Number(
      db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='entity_access_admin_bypass'").get().n,
    );
    assert.strictEqual(bypassCount(), 0, 'O2_BASELINE_NO_BYPASS_ROWS');

    // ① 别人拥有的任务：非 admin 路径会被 owner_mismatch 拒绝 → admin 直通必须留痕。
    const foreignTaskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,responsible_user_id,target_summary)
      VALUES ('O2-T','O2 任务','analysis','draft','S4 操作员',?,?,'O2')`).run(operatorId, operatorId).lastInsertRowid);
    guard.assertEntityAccess(admin, 'task', foreignTaskId, 'read');
    assert.strictEqual(bypassCount(), 1, 'O2_ADMIN_BYPASS_IS_ACCOUNTED：他人任务上的 admin 直通必须留痕');
    const bypassDetail = JSON.parse(db.prepare(
      "SELECT detail_json FROM audit_logs WHERE action_code='entity_access_admin_bypass' ORDER BY id DESC LIMIT 1",
    ).get().detail_json);
    assert.strictEqual(bypassDetail.target_type, 'task');
    assert.strictEqual(bypassDetail.target_id, foreignTaskId);
    assert.strictEqual(bypassDetail.operation, 'read');
    assert.strictEqual(bypassDetail.suppressed_repeat_window_ms, 60000,
      'O2_SUPPRESSION_WINDOW_MUST_BE_DISCLOSED：抑制窗口是有损记账，必须写进记录本身');

    // ② 抑制窗口内重复访问不重复记账（记录含义是"窗口内至少一次"）。
    guard.assertEntityAccess(admin, 'task', foreignTaskId, 'read');
    assert.strictEqual(bypassCount(), 1, 'O2_SUPPRESSION_WINDOW_DEDUPES');

    // ③ 同实体不同动作是不同事件，必须各记一笔。
    guard.assertEntityAccess(admin, 'task', foreignTaskId, 'write');
    assert.strictEqual(bypassCount(), 2, 'O2_ACTION_IS_PART_OF_THE_EVENT_KEY');

    // ④ 非 admin 路径本就放行的对象（global_authenticated）不记账，避免淹没成噪声。
    const o2ProjectId = Number(db.prepare("INSERT INTO scaleup_projects (name,status) VALUES ('O2 Project','active')").run().lastInsertRowid);
    guard.assertEntityAccess(admin, 'project', o2ProjectId, 'read');
    assert.strictEqual(bypassCount(), 2, 'O2_NO_NOISE_WHEN_NON_ADMIN_PATH_WOULD_ALSO_ALLOW');

    // ⑤ admin 自己是责任人时同样不算直通。
    const ownTaskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,responsible_user_id,target_summary)
      VALUES ('O2-T2','O2 自有任务','analysis','draft','S4 管理员',?,?,'O2')`).run(adminId, adminId).lastInsertRowid);
    guard.assertEntityAccess(admin, 'task', ownTaskId, 'read');
    assert.strictEqual(bypassCount(), 2, 'O2_OWNER_ADMIN_IS_NOT_A_BYPASS');

    // ⑥ 记账失败不得反过来削弱既有 admin 直通（fail-open 是这一处的正确取向）。
    auditRepository.writeAuditLog = () => { throw new Error('injected audit failure'); };
    try {
      guard.__resetAdminBypassAuditWindow();
      const stillAllowed = guard.assertEntityAccess(admin, 'task', foreignTaskId, 'execute');
      assert.strictEqual(stillAllowed.reason, 'admin', 'O2_AUDIT_FAILURE_MUST_NOT_BREAK_ADMIN_PASSTHROUGH');
    } finally {
      auditRepository.writeAuditLog = originalWriteAudit;
    }

    // ── 源码级防回归：具名 IPC，不复用 setting:* 或任何单键写路径 ─────────
    const accessScopeSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'access-scope.ts'), 'utf8');
    assert(!/setting:(get|set)/.test(accessScopeSource), 'S4 must not reuse setting:* single-key write path');
    assert(accessScopeSource.includes("ctx.requireAdmin()"), 'S4 grant/revoke/query must all require admin');
    assert(accessScopeSource.includes('getDatabase().transaction'), 'S4 grant/revoke must be atomic with audit');

    console.log('V6.3 S4 access-scope grant/revoke real-IPC red/green regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
