'use strict';

/**
 * V6.8 S4-2b（S4 方案 §1.2、§3.4、§6.1 license-guard 行）：放大推演的外发入口也要过许可门。
 *
 * 放大页整页与 scaleupDeduction:* 建任务通道早就受许可证 `scaleup` 键约束；缺口在后面——任务建出来以后，
 * 「开始分析 / 外发」走通用任务通道，不经过那道门，许可证降档（不再含 scaleup）或过期后，已建的放大推演任务仍可发出去。
 * 本门锁定：外发入口（直连分析 callExternalModel、离线包导出）对 scale_up_deduction 再过一次同口径的许可门，
 * 且在任何 ML / 脱敏 / 网络动作之前拒绝（零外发、零脱敏映射、零 ML 调用）。
 *
 * 正向：含 scaleup 键的许可证可建可发；开发 / 测试 / 沙盘（无证、非打包版或非正式模式）沿用现有口径放行。
 * 仍须挡住：① 无证 ∧ 打包版 ∧ 正式模式 → 建任务被拒、已建任务外发被拒；② 已建任务后许可证降档（有证不含 scaleup）→ 外发被拒；
 *   ③ 有证不含 scaleup → 建任务被拒；④ 许可证过期（硬过期）∧ 打包版 → 外发被拒；⑤ 离线包导出同样被拒且不落文件；
 *   ⑥ 其它任务类型不受这道门影响（防过度拦截）。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2b-*。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');
const { buildWorld, dist, root } = require('./helpers/s4-deduction-world');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-lic-'));
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const restoreAll = () => originals.splice(0).reverse().forEach(([object, key, value]) => { try { object[key] = value; } catch (_) {} });
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-lic.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db } = w;
    const license = require(dist('services', 'license-service'));
    const svc = license.licenseService;
    const context = require(dist('main', 'ipc-context'));
    const callService = require(dist('services', 'external-model-call-service')).externalModelCallService;
    const modelConfig = require(dist('services', 'model-config-service')).modelConfigService;
    const ml = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const transport = require(dist('services', 'outbound', 'http-transport'));
    const outboundPreview = require(dist('main', 'outbound-preview-approval'));
    const llmGateway = require(dist('services', 'llm-gateway'));
    const { cdpExportService } = require(dist('services', 'cdp-export-service'));
    const { taskRepository } = require(dist('repositories', 'task-repository'));

    const taskId = w.create().task_id;
    const cloud = modelConfig.saveProvider({
      id: 's42l-cloud', name: 'S42L Cloud', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', model_name: 'stub', api_key: 'synthetic-test-key', enabled: true, timeout_ms: 1000,
    });
    // 同工艺的普通孪生任务（只有任务类型不同）
    const ordinary = taskRepository.createTask({
      task_name: 'S42 普通孪生', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
      target_summary: '普通任务', creator_name: 'S42', creator_user_id: w.adminId, process_code: w.TO,
    });
    {
      const area = Number(db.prepare('INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,1)').run(ordinary.id, 'OA', '普通区').lastInsertRowid);
      const stage = Number(db.prepare('INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,1)').run(ordinary.id, area, 'OS', '普通段').lastInsertRowid);
      const unit = Number(db.prepare("INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,'reactor',1)").run(ordinary.id, stage, 'OU', '普通釜').lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
        VALUES (?,?,?,?,?,?,1)`).run(ordinary.id, stage, unit, 's42t_temp', '目标反应温度', 190.5);
    }
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id IN (?, ?)').run(taskId, ordinary.id);

    const mlCalls = { n: 0 };
    const states = {
      none: { valid: false, in_grace_period: false, features: [] },
      expired: { valid: false, in_grace_period: false, features: ['scaleup'] },
      flagship: { valid: true, in_grace_period: false, features: ['econ.advanced', 'scaleup', 'doe'] },
      downgraded: { valid: true, in_grace_period: false, features: ['econ.advanced'] },
    };
    const setLicense = (state, packaged) => {
      restoreAll();
      replace(svc, 'getLicenseStatus', () => state);
      license._setPackagedProductionProbeForTests(packaged === null ? null : () => packaged);
      replace(ml, 'isModelLoadedForProcess', async () => false);
      replace(ml, 'predict', async () => { mlCalls.n++; throw new Error('许可被拒时不应有 ML 调用'); });
      replace(ml, 'predictEphemeral', async () => { mlCalls.n++; throw new Error('许可被拒时不应有 ML 调用'); });
      replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
    };
    const send = async id => {
      const bodies = [];
      replace(transport, 'executeHttpAttempt', async (_u, _h, body) => { bodies.push(body); return { ok: true, httpStatus: 200, responseText: '{}', thrownError: null, isTimeout: false, isRetryable: false }; });
      outboundPreview.setOutboundPreviewWindowProvider(() => ({
        isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
        webContents: { isDestroyed: () => false, send: (channel, request) => {
          if (channel === 'model:outboundPreviewRequired') outboundPreview.resolveOutboundPreviewApproval(request.preview_id, request.task_id, request.can_send ? request.request_sha256 : null);
        } },
      }));
      callService.setConfig(modelConfig.buildProviderCallConfig(cloud));
      mlCalls.n = 0;
      const mappingsBefore = db.prepare('SELECT COUNT(*) AS n FROM task_field_mappings WHERE task_id=?').get(id).n;
      let result;
      try { result = await callService.callExternalModel(id, 'S42L', { forceProviderId: 's42l-cloud', suppressFinalTransition: true }); }
      finally { outboundPreview.setOutboundPreviewWindowProvider(null); }
      const mappingsAfter = db.prepare('SELECT COUNT(*) AS n FROM task_field_mappings WHERE task_id=?').get(id).n;
      return { result, bodies, mlCalls: mlCalls.n, newMappings: mappingsAfter - mappingsBefore };
    };
    const assertBlocked = (out, label) => {
      assert.strictEqual(out.result.success, false, `${label}：必须失败`);
      assert.ok(/\[SCALEUP_LICENSE_REQUIRED\]/.test(out.result.error_message), `${label}：错误带原因码：${out.result.error_message}`);
      assert.ok(/许可证/.test(out.result.error_message), `${label}：给人话：${out.result.error_message}`);
      assert.strictEqual(out.bodies.length, 0, `${label}：零外发`);
      assert.strictEqual(out.mlCalls, 0, `${label}：零 ML 调用`);
      assert.strictEqual(out.newMappings, 0, `${label}：脱敏之前就拒了（零脱敏映射）`);
      assert.strictEqual(out.result.decision_evidence && out.result.decision_evidence.decision_allowed, false);
    };
    const registerHandlers = () => {
      const handlers = new Map();
      replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
      require(dist('main', 'ipc', 'scaleup')).registerScaleupHandlers(context.createIpcContext());
      return (channel, ...args) => { const h = handlers.get(channel); assert.ok(h, '未注册 ' + channel); return h({}, ...args); };
    };
    context.setCurrentUser({ id: w.adminId, username: 's42-admin', display_name: 'S42 管理员', role: 'admin' });
    // 令牌门由 deduction-task 门负责；本门每次建任务都带一个有效令牌，只检验许可门
    const caps = require(dist('main', 'ipc-capabilities'));
    const token = () => caps.capabilityManager.issue('scaleup.edit', w.adminId);

    // ═══ 正向 ══════════════════════════════════════════════════════════════════════════
    await test('① 含 scaleup 键的许可证（打包版 · 正式模式）：可建可发——建任务通道放行，外发请求真正发出（HTTP 桩收到 1 次）', async () => {
      setLicense(states.flagship, true);
      const invoke = registerHandlers();
      const created = await invoke('scaleupDeduction:create', w.input, token());
      assert.strictEqual(created.ok, true, JSON.stringify(created));
      const out = await send(taskId);
      assert.strictEqual(out.bodies.length, 1, `应发出请求（${out.result.error_message}）`);
      assert.ok(!/SCALEUP_LICENSE_REQUIRED/.test(out.result.error_message || ''));
    });

    await test('④ 开发 / 测试 / 沙盘（无证，非打包版或非正式模式）沿用现有口径放行：建与发都不被这道门拦', async () => {
      setLicense(states.none, false);
      const invoke = registerHandlers();
      assert.strictEqual((await invoke('scaleupDeduction:create', w.input, token())).ok, true);
      const out = await send(taskId);
      assert.strictEqual(out.bodies.length, 1, out.result.error_message);
      // 探测函数还原为真实探测（测试进程不是打包版）：同样放行
      setLicense(states.none, null);
      const out2 = await send(taskId);
      assert.strictEqual(out2.bodies.length, 1, out2.result.error_message);
    });

    // ═══ 仍须挡住 ═══════════════════════════════════════════════════════════════════════
    await test('① 无证 ∧ 打包版 ∧ 正式模式：建任务被拒（零写入）；已建的放大推演任务外发同样被拒（零外发 / 零 ML / 零脱敏映射）', async () => {
      setLicense(states.none, true);
      const invoke = registerHandlers();
      const t0 = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
      const denied = await invoke('scaleupDeduction:create', w.input, token());
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(denied.errorCode, 'LICENSE_REQUIRED');
      assert.ok(/尚未导入有效的许可证/.test(denied.errorMsg || ''), denied.errorMsg);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, t0);
      assertBlocked(await send(taskId), '无证打包正式');
    });

    await test('② 已建任务后许可证降档（有证但不含 scaleup）：外发被拒——零外发 / 零 ML / 零脱敏映射，审计留痕', async () => {
      setLicense(states.downgraded, true);
      const out = await send(taskId);
      assertBlocked(out, '降档');
      assert.ok(/当前许可证不包含「研发放大推演」/.test(out.result.error_message), out.result.error_message);
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='DECISION_EVIDENCE_BLOCKED' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(taskId);
      assert.ok(audit && audit.detail_json.includes('SCALEUP_LICENSE_REQUIRED'), '阻断要落审计');
    });

    await test('③ 有证但不含 scaleup：建任务通道也被拒', async () => {
      setLicense(states.downgraded, true);
      const invoke = registerHandlers();
      const t0 = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
      const denied = await invoke('scaleupDeduction:create', w.input, token());
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(denied.errorCode, 'LICENSE_REQUIRED');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, t0);
      for (const channel of ['scaleupDeduction:assess', 'scaleupDeduction:list']) {
        const r = await invoke(channel, channel.endsWith('list') ? { project_id: w.projectId } : w.input);
        assert.strictEqual(r.errorCode, 'LICENSE_REQUIRED', channel);
      }
    });

    await test('④ 许可证硬过期 ∧ 打包版：外发被拒（过期不是演示态）；同一过期状态在非打包版仍放行', async () => {
      setLicense(states.expired, true);
      assertBlocked(await send(taskId), '过期打包');
      setLicense(states.expired, false);
      const out = await send(taskId);
      assert.strictEqual(out.bodies.length, 1, '非打包版过期：沿用演示态口径放行（' + out.result.error_message + '）');
    });

    await test('⑤ 离线包导出同样是一次外发：降档 / 打包版无证时拒绝，且不落文件、不写导出日志', async () => {
      const file = path.join(dir, 'blocked.cdp');
      for (const [state, packaged] of [[states.downgraded, true], [states.none, true]]) {
        setLicense(state, packaged);
        const logsBefore = db.prepare('SELECT COUNT(*) AS n FROM task_export_logs').get().n;
        let error = null;
        try { await cdpExportService.exportTaskToPath(taskId, file, {}, 'S42L'); } catch (e) { error = e; }
        assert.ok(error, '应拒绝');
        assert.ok(/许可证/.test(error.message), error.message);
        assert.ok(!fs.existsSync(file), '不得落文件');
        assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_export_logs').get().n, logsBefore);
      }
      // 含 scaleup 的许可证不被这道门拦（后续可能因没有启用模型配置等其它原因失败，但不是许可原因）
      setLicense(states.flagship, true);
      let other = null;
      try { await cdpExportService.exportTaskToPath(taskId, file, {}, 'S42L'); } catch (e) { other = e; }
      assert.ok(!other || !/许可证/.test(other.message), '含 scaleup 键时不应是许可原因：' + (other && other.message));
    });

    await test('⑥ 其它任务类型不受这道门影响：同一降档 / 无证状态下，普通孪生任务照常发出', async () => {
      for (const [state, packaged] of [[states.downgraded, true], [states.none, true], [states.expired, true]]) {
        setLicense(state, packaged);
        const out = await send(ordinary.id);
        assert.strictEqual(out.bodies.length, 1, `普通任务不应被放大推演的许可门拦下（${out.result.error_message}）`);
        assert.ok(!/SCALEUP_LICENSE_REQUIRED/.test(out.result.error_message || ''));
      }
    });

    await test('结构：许可门在 callExternalModel 里先于图谱 / ML / 脱敏等一切动作；离线导出在 buildPayload 开头；判据与 scaleup 通道同一个（requireFeatureIfLicensed(scaleup)）', () => {
      const svcSrc = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
      const gate = svcSrc.indexOf('assertScaleupDeductionLicense(task.task_type)');
      assert.ok(gate > 0, '外发主链要调用许可门');
      for (const later of ['contextRetrievalService.retrieve', 'refreshScaleupMlPrior(taskId)', 'taskContextBuilder.build(taskDetail)', 'mlBridgeService.predict']) {
        assert.ok(svcSrc.indexOf(later) > gate, `许可门必须先于 ${later}`);
      }
      const guard = fs.readFileSync(path.join(root, 'src/services/outbound/scaleup-deduction-license-guard.ts'), 'utf8');
      assert.match(guard, /licenseService\.requireFeatureIfLicensed\('scaleup'\)/);
      assert.match(guard, /isScaleupDeductionTaskType\(taskType\)/);
      const cdp = fs.readFileSync(path.join(root, 'src/services/cdp-export-service.ts'), 'utf8');
      assert.ok(cdp.indexOf('assertScaleupDeductionLicense(task.task_type)') > cdp.indexOf('private async buildPayload(')
        && cdp.indexOf('assertScaleupDeductionLicense(task.task_type)') < cdp.indexOf('taskContextBuilder.build(taskDetail)'));
    });
  } finally {
    try { license0(); } catch (_) {}
    restoreAll();
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2b 放大推演许可门：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}
function license0() {
  require(path.join(root, 'dist', 'services', 'license-service'))._setPackagedProductionProbeForTests(null);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
