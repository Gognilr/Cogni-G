'use strict';

/**
 * V6.8 H14：待确认经验草稿进驾驶舱待办。
 *
 * 缺陷（S5-3 复核发现）：经验草稿在提交执行反馈时即时生成，只活在「沉淀为专家经验」卡的内存里，点「跳过」即丢，
 * 驾驶舱无从计数；方案 §8 要求「待确认草稿进驾驶舱待办，专家确认一次即生效」。
 * 修：迁移 v113 建台账 experience_drafts（待确认 / 已确认 / 已忽略 + 来源任务 + 生成依据 + 生成时间），
 *    提交反馈的同一事务里落库（同一来源幂等），驾驶舱待办增第五类，沉淀卡与待办读同一份数据；本地规则生成，不调用大模型。
 *
 * 编号 ①–⑩ 与 docs/V6.8/取证/运行产物/H14-20261009/mutations.json 的变异反例一一对应。
 *   ① 反馈后草稿落库（来源任务 / 生成依据 / 生成时间 / 待确认）并出现在待办（列表通道与待办行模型）
 *   ② 确认一次即入经验库（启用、带来源任务、可就地改标题）、写审计、离开待办；再确认被拒且不重复入库
 *   ③ 忽略后不再出现、不入经验库；再忽略被拒
 *   ④ 重复提交同一反馈不重复生成；已确认 / 已忽略的行不会被再次生成"复活"
 *   ⑤ 放大推演任务的反馈不产生草稿
 *   ⑥ 零大模型调用：源码静态扫描 + 提交反馈期间网络出口计数为 0
 *   ⑦ 沉淀卡与待办读同一份数据（同一批 draft_id；卡走新通道确认而不是旧的无台账入库）
 *   ⑧ 界面纪律：弹窗正文转义、不露经验编码与任务编码、新文案有英文、无内联 JS
 *   ⑨ 迁移 v113 三类证据（新库 / 老库升级保留数据 / 幂等）+ 触发器 + 反向脚本
 *   ⑩ 接线：preload 出口有页面消费者、链尾、npm 脚本长度上限
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-h14-'));
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'h14.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));
    const { experienceDraftService } = require(dist('services', 'experience-draft-service'));

    const ownerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('h14-owner','H14 专家','x','operator')").run().lastInsertRowid);
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('h14_review','经验沉淀回归工艺',0)").run();
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary,process_code)
      VALUES (?,?,?,'decision_finalized','H14 专家',?,'H14','h14_review')`);
    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
       action_target_code,action_target_name,action_direction,expert_decision_status,final_execution_value,unit)
      VALUES (?,?,'adjustment','quality',?,'field','f_h14','反应温度','increase',?,?,'℃')`);
    const taskA = Number(addTask.run('H14-A', '提升收率调优', 'process_optimization', ownerId).lastInsertRowid);
    addRec.run(taskA, 'H14-A-R1', '提升收率', 'accepted', 520);
    addRec.run(taskA, 'H14-A-R2', '降低能耗', 'rejected', null);
    const taskScale = Number(addTask.run('H14-S', '放大推演任务', 'scale_up_deduction', ownerId).lastInsertRowid);
    addRec.run(taskScale, 'H14-S-R1', '放大后提升收率', 'accepted', 520);
    const taskB = Number(addTask.run('H14-B', '第二个调优', 'process_optimization', ownerId).lastInsertRowid);
    addRec.run(taskB, 'H14-B-R1', '稳定产品质量', 'accepted', 100);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    context.setCurrentUser({ id: ownerId, username: 'h14-owner', display_name: 'H14 专家', role: 'operator' });
    require(dist('main', 'ipc', 'rule')).registerRuleHandlers(context.createIpcContext());
    const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);

    // 网络出口计数（⑥）：提交反馈期间任何 fetch / http 请求都记一笔
    let netCalls = 0;
    const realFetch = global.fetch;
    global.fetch = (...a) => { netCalls++; return realFetch ? realFetch(...a) : Promise.reject(new Error('no fetch')); };
    const http = require('http'); const https = require('https');
    const realHttpReq = http.request; const realHttpsReq = https.request;
    http.request = (...a) => { netCalls++; return realHttpReq.apply(http, a); };
    https.request = (...a) => { netCalls++; return realHttpsReq.apply(https, a); };

    const payloadA = { task_id: taskA, actual_execution_note: '已执行', actual_result_summary: '收率提升', actual_values_json: JSON.stringify({ f_h14: 520 }), idempotency_key: 'h14-a-1' };
    const first = await invoke('workflow:submitExecutionFeedback', payloadA);
    const netAfterSubmit = netCalls;
    const draftRows = () => db.prepare('SELECT * FROM experience_drafts WHERE source_task_id = ? ORDER BY id').all(taskA);

    await test('① 反馈后草稿落库（来源任务 / 生成依据 / 生成时间 / 待确认）并出现在待办', async () => {
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      assert.strictEqual(first.data.experienceCandidates.length, 2, '采纳 1 条 + 驳回 1 条 = 2 份草稿');
      const rows = draftRows();
      assert.strictEqual(rows.length, 2);
      for (const r of rows) {
        assert.strictEqual(r.status, 'pending'); assert.strictEqual(r.source_task_id, taskA);
        assert.ok(r.basis_text && r.basis_text.includes('提升收率调优'), '生成依据指名来源任务：' + r.basis_text);
        assert.ok(r.generated_at && !Number.isNaN(Date.parse(r.generated_at)), '生成时间');
        assert.ok(JSON.parse(r.draft_json).experience_body, '草稿全文落库');
      }
      assert.deepStrictEqual(rows.map(r => r.polarity).sort(), ['negative', 'positive']);
      const list = await invoke('experienceDraft:list');
      assert.strictEqual(list.ok, true); assert.strictEqual(list.data.count, 2);
      // 待办行模型：第五类，数字取自同一通道
      const env = loadRenderer(['src/renderer/pages/page-dashboard.js'], { window: { api: {} } });
      const model = env.window.dashTodoModel({ expDrafts: list.data }, false);
      const row = model.rows.find(r => r.kind === 'experience_draft');
      assert.ok(row, '待办缺第五类'); assert.strictEqual(row.count, 2); assert.strictEqual(row.action, 'dash.openExperienceDrafts');
      assert.strictEqual(model.rows.length, 5, '管理员视图共五类');
    });

    await test('② 确认一次即入经验库（启用 / 带来源任务 / 可改标题）、写审计、离开待办；再确认被拒且不重复入库', async () => {
      const pos = draftRows().find(r => r.polarity === 'positive');
      const before = Number(db.prepare('SELECT COUNT(*) n FROM expert_experiences').get().n);
      const res = await invoke('experienceDraft:confirm', { draft_id: pos.id, experience_title: '收率经验·人工改名' });
      assert.strictEqual(res.ok, true, JSON.stringify(res));
      const exp = db.prepare('SELECT * FROM expert_experiences WHERE id = ?').get(res.data.experience_id);
      assert.ok(exp && exp.enabled === 1, '入库即启用');
      assert.strictEqual(exp.source_task_id, taskA); assert.strictEqual(exp.experience_title, '收率经验·人工改名');
      assert.strictEqual(exp.owner_expert_name, 'H14 专家', '操作者取主进程会话');
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM expert_experiences').get().n), before + 1);
      const after = db.prepare('SELECT * FROM experience_drafts WHERE id = ?').get(pos.id);
      assert.strictEqual(after.status, 'confirmed'); assert.strictEqual(after.expert_experience_id, exp.id); assert.ok(after.decided_at && after.decided_by === 'H14 专家');
      assert.ok(Number(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_code='EXPERIENCE_CREATED' AND action_target_id = ?").get(exp.id).n) >= 1, '入库写审计');
      assert.strictEqual((await invoke('experienceDraft:list')).data.count, 1, '确认后离开待办');
      const again = await invoke('experienceDraft:confirm', { draft_id: pos.id });
      assert.strictEqual(again.ok, false); assert.strictEqual(again.errorCode, 'DRAFT_NOT_PENDING');
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM expert_experiences').get().n), before + 1, '再确认不重复入库');
    });

    await test('③ 忽略后不再出现、不入经验库；再忽略被拒', async () => {
      const neg = draftRows().find(r => r.polarity === 'negative');
      const before = Number(db.prepare('SELECT COUNT(*) n FROM expert_experiences').get().n);
      const res = await invoke('experienceDraft:ignore', { draft_id: neg.id });
      assert.strictEqual(res.ok, true, JSON.stringify(res));
      assert.strictEqual(db.prepare('SELECT status FROM experience_drafts WHERE id = ?').get(neg.id).status, 'ignored');
      assert.strictEqual((await invoke('experienceDraft:list')).data.count, 0, '忽略后不再出现');
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM expert_experiences').get().n), before, '忽略不入库');
      const again = await invoke('experienceDraft:ignore', { draft_id: neg.id });
      assert.strictEqual(again.ok, false); assert.strictEqual(again.errorCode, 'DRAFT_NOT_PENDING');
      const confirmIgnored = await invoke('experienceDraft:confirm', { draft_id: neg.id });
      assert.strictEqual(confirmIgnored.ok, false, '已忽略的草稿不能再被确认入库');
    });

    await test('④ 重复提交同一反馈不重复生成；已确认 / 已忽略的行不会被再次生成"复活"', async () => {
      const replay = await invoke('workflow:submitExecutionFeedback', payloadA);
      assert.strictEqual(replay.ok, true); assert.strictEqual(replay.data.idempotent, true);
      assert.deepStrictEqual(replay.data.experienceCandidates, [], '已处理完的草稿不再作为候选回传');
      assert.strictEqual(draftRows().length, 2, '重复提交不新增草稿行');
      // 直接再生成一次：行数与状态都不变
      const statusBefore = draftRows().map(r => r.status).sort();
      experienceDraftService.persistForTask(taskA);
      experienceDraftService.persistForTask(taskA);
      assert.strictEqual(draftRows().length, 2);
      assert.deepStrictEqual(draftRows().map(r => r.status).sort(), statusBefore, '状态不被重置');
      // 待确认的行再生成两次也只有一行
      const fb = await invoke('workflow:submitExecutionFeedback', { task_id: taskB, actual_result_summary: '稳定', idempotency_key: 'h14-b-1' });
      assert.strictEqual(fb.ok, true);
      experienceDraftService.persistForTask(taskB); experienceDraftService.persistForTask(taskB);
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM experience_drafts WHERE source_task_id = ?').get(taskB).n), 1);
      assert.strictEqual(experienceDraftService.listPendingForTask(taskB).length, 1);
    });

    await test('⑤ 放大推演任务的反馈不产生草稿（也不落库、不进候选）', async () => {
      const res = await invoke('workflow:submitExecutionFeedback', { task_id: taskScale, actual_result_summary: '放大后收率', idempotency_key: 'h14-s-1' });
      assert.strictEqual(res.ok, true, JSON.stringify(res));
      assert.deepStrictEqual(res.data.experienceCandidates, []);
      assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM experience_drafts WHERE source_task_id = ?').get(taskScale).n), 0);
      assert.deepStrictEqual(experienceDraftService.persistForTask(taskScale), []);
      const { closedLoopService } = require(dist('services', 'closed-loop-service'));
      assert.deepStrictEqual(closedLoopService.generateExperienceDrafts(taskScale), [], '生成入口本身也排除');
      // 对照：同样形态的普通任务确实会生成
      assert.ok(closedLoopService.generateExperienceDrafts(taskB).length >= 1);
    });

    await test('⑥ 零大模型调用：提交反馈期间网络出口计数为 0；草稿链路源码不引入模型 / 网络模块', async () => {
      assert.strictEqual(netAfterSubmit, 0, '提交反馈期间发生了网络请求：' + netAfterSubmit);
      assert.strictEqual(netCalls, 0, '整条链路期间发生了网络请求：' + netCalls);
      const FORBIDDEN = /model-gateway|model-client|llm|openai|anthropic|axios|node-fetch|ml-bridge|\bfetch\s*\(|https?\.request|net\.request|cdp-gateway/i;
      for (const rel of ['src/services/experience-draft-service.ts', 'src/services/execution-feedback-workflow-service.ts']) {
        const code = stripComments(read(rel));
        assert.ok(!FORBIDDEN.test(code), `${rel} 含模型 / 网络调用：${(code.match(FORBIDDEN) || [])[0]}`);
      }
      const cl = read('src/services/closed-loop-service.ts');
      const seg = stripComments(cl.slice(cl.indexOf('generateExperienceDrafts(taskId: number)'), cl.indexOf('private _parseRejectionTags')));
      assert.ok(seg.length > 500 && !FORBIDDEN.test(seg), '生成草稿的本地规则段含模型 / 网络调用');
    });

    await test('⑦ 沉淀卡与待办读同一份数据：卡的候选就是台账行（同一批 draft_id），卡走新通道确认 / 忽略', async () => {
      const ids = first.data.experienceCandidates.map(c => c.draft_id).sort((a, b) => a - b);
      assert.deepStrictEqual(ids, draftRows().map(r => r.id).sort((a, b) => a - b), '卡拿到的 draft_id 就是台账行 id');
      for (const c of first.data.experienceCandidates) assert.ok(c.basis_text && c.source_task_id === taskA);
      const page = read('src/renderer/pages/page-decision-center.js');
      const seg = page.slice(page.indexOf('window.saveExperienceHarvest ='), page.indexOf('P2-T7：驳回原因 Drawer'));
      assert.ok(seg.includes('window.api.experienceDraft.confirm(') && seg.includes('window.api.experienceDraft.ignore('), '卡须走台账的确认 / 忽略通道');
      assert.ok(!seg.includes('convertDraftToExperience'), '卡不得再走无台账的旧入库通道（否则确认后待办里仍有这条）');
      const skip = page.slice(page.indexOf('window.skipExperienceHarvest ='), page.indexOf('window.saveExperienceHarvest ='));
      assert.ok(!skip.includes('experienceDraft.ignore'), '跳过不得丢草稿：它们留在待办里');
      const dash = read('src/renderer/pages/page-dashboard.js');
      assert.ok(dash.includes('window.api.experienceDraft.list()') && dash.includes('window.api.experienceDraft.confirm(') && dash.includes('window.api.experienceDraft.ignore('));
    });

    await test('⑧ 界面纪律：弹窗正文转义、不露经验编码与任务编码、新文案有英文、新增代码无内联 JS', async () => {
      const env = loadRenderer(['src/renderer/pages/page-dashboard.js'], { window: { api: {} } });
      const html = env.window.dashExpDraftModalBody([{
        draft_id: 7, experience_title: '<b>收率</b>经验', polarity: 'positive', recommended_action: '提高 <i>温度</i>', success_signal: '收率"上升"',
        forbidden_action: null, risk_signal: null, basis_text: '任务「<u>x</u>」：专家采纳了建议', experience_code: 'EXP-POS-0001-REC-1', source_task_id: 1,
      }]);
      assert.ok(html.includes('&lt;b&gt;收率&lt;/b&gt;经验') && !html.includes('<b>收率'), '标题转义');
      assert.ok(html.includes('&lt;i&gt;温度&lt;/i&gt;') && html.includes('收率&quot;上升&quot;') && html.includes('&lt;u&gt;x&lt;/u&gt;'), '正文 / 信号 / 依据转义');
      assert.ok(!/EXP-[A-Z]+-|H14-A|AT-\d|draft_id|source_task_id/.test(html.replace(/data-arg="[^"]*"|data-exp-draft-id="[^"]*"/g, '')), '界面不露编码');
      assert.ok(/data-act="dash\.expDraftConfirm"/.test(html) && /data-act="dash\.expDraftIgnore"/.test(html), '确认 / 忽略走 data-action 委托');
      const empty = env.window.dashExpDraftModalBody([]);
      assert.ok(empty.includes('当前没有待确认的经验草稿'));
      const en = read('src/renderer/locales/en.js');
      for (const key of ['待确认经验草稿（执行反馈沉淀）', '待确认经验草稿', '当前没有待确认的经验草稿', '已存入专家经验库', '已忽略这条经验草稿', '经验草稿已留在驾驶舱待办里，稍后可以确认', '经验草稿暂时读取不了']) {
        assert.ok(en.includes(`"${key}":`), '缺英文：' + key);
      }
      const dash = read('src/renderer/pages/page-dashboard.js');
      const mine = dash.slice(dash.indexOf('async function _fetchExperienceDrafts'), dash.indexOf('async function _fetchCapabilityProgress'));
      assert.ok(mine.length > 1000 && !/onclick=|onchange=|javascript:/i.test(mine), '新增代码不得有内联 JS');
    });

    await test('⑨ 迁移 v113：新库有表 / 索引 / 触发器；老库升级保留数据；幂等；触发器挡非法状态；反向脚本可回退', async () => {
      const names = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%experience_drafts%'").all().map(r => r.name);
      for (const n of ['experience_drafts', 'idx_experience_drafts_status', 'idx_experience_drafts_task', 'trg_experience_drafts_state_insert', 'trg_experience_drafts_state_update']) assert.ok(names.includes(n), '新库缺 ' + n);
      const mig = require(dist('main', 'db-migrations'));
      const old = new Database(':memory:');
      old.exec('CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, task_code TEXT)');
      old.prepare("INSERT INTO analysis_tasks (task_code) VALUES ('OLD-1')").run();
      mig.migrateV113ForTest(old); mig.migrateV113ForTest(old);
      assert.strictEqual(old.prepare("SELECT task_code c FROM analysis_tasks WHERE id=1").get().c, 'OLD-1', '升级保留数据');
      const ins = (status, polarity = 'positive', json = '{}', code = 'C' + Math.random()) => () =>
        old.prepare("INSERT INTO experience_drafts (source_task_id, experience_code, polarity, draft_json, basis_text, status, generated_at) VALUES (1,?,?,?,'依据',?,'2026-10-09')").run(code, polarity, json, status);
      assert.throws(ins('weird'), /EXPERIENCE_DRAFT_STATE_INVALID/);
      assert.throws(ins('pending', 'sideways'), /EXPERIENCE_DRAFT_STATE_INVALID/);
      assert.throws(ins('pending', 'positive', 'not json'), /EXPERIENCE_DRAFT_STATE_INVALID/);
      ins('pending', 'positive', '{}', 'DUP')();
      assert.throws(ins('pending', 'positive', '{}', 'DUP'), /UNIQUE/, '同一来源 + 同一编码只能一行');
      assert.throws(() => old.prepare("UPDATE experience_drafts SET status='bogus'").run(), /EXPERIENCE_DRAFT_STATE_INVALID/);
      old.exec(mig.V113_REVERSE_SQL);
      assert.ok(!old.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%experience_drafts%'").all().length, '反向脚本删表与索引与触发器');
      old.close();
      const head = Math.max(...fs.readdirSync(dist('main', 'migrations')).map(f => /^v(\d+)\.js$/.exec(f)).filter(Boolean).map(m => Number(m[1])));
      // V6.9 起后续迁移继续往上加：守的是 v113 在链上且基线与源码 head 同步，不是 head 恒为 113
      assert.ok(head >= 113, '迁移 head 至少为 v113（H18 占 v112）');
      assert.ok(read('docs/CURRENT_BASELINE.md').includes(`migration-head=${head}`), '基线同步');
      assert.ok(/113: \{ drop: mig\.V113_REVERSE_SQL/.test(read('test/domains/migration-reliability.js')), 'LATEST_PACK_ARTIFACTS 登记');
    });


    await test('Q111 exact source, denial, collision and final audit rollback', async () => {
      const row = db.prepare('SELECT * FROM experience_drafts WHERE source_task_id=?').get(taskB);
      const pending = () => db.prepare('SELECT status,expert_experience_id FROM experience_drafts WHERE id=?').get(row.id);
      const unchanged = () => assert.deepStrictEqual(pending(), { status: 'pending', expert_experience_id: null });
      const confirm = () => invoke('experienceDraft:confirm', { draft_id: row.id });
      for (const id of [String(taskB), -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.strictEqual((await invoke('experienceDraft:list', { task_id: id })).ok, false);
      }
      context.setCurrentUser(null);
      try {
        assert.strictEqual((await invoke('experienceDraft:list', { task_id: taskB })).ok, false);
        assert.strictEqual((await confirm()).ok, false);
        unchanged();
      } finally {
        context.setCurrentUser({ id: ownerId, username: 'h14-owner', display_name: 'H14 专家', role: 'operator' });
      }
      const codeA = draftRows().find(r => r.status === 'confirmed').experience_code;
      const changeCode = db.prepare('UPDATE experience_drafts SET experience_code=? WHERE id=?');
      changeCode.run(codeA, row.id);
      try {
        const failed = await confirm();
        assert.strictEqual(failed.errorCode, 'DRAFT_CODE_CONFLICT', JSON.stringify(failed));
        unchanged();
      } finally { changeCode.run(row.experience_code, row.id); }
      const { auditRepository } = require(dist('repositories', 'audit-repository'));
      const original = auditRepository.writeAuditLog;
      let attempted = 0;
      auditRepository.writeAuditLog = function(entry) {
        if (entry.action_code === 'EXPERIENCE_CREATED') { attempted++; throw new Error('forced draft audit failure'); }
        return original.call(this, entry);
      };
      try {
        assert.strictEqual((await confirm()).ok, false);
        assert.strictEqual(attempted, 1);
        unchanged();
        assert.strictEqual(db.prepare('SELECT count(*) n FROM expert_experiences WHERE experience_code=?').get(row.experience_code).n, 0);
      } finally { auditRepository.writeAuditLog = original; }
      console.log('PASS Q111 exact source, denial, conflict, failed final audit rolled back');
    });

    await test('Q111 复盘只消费当前任务真实待办；取消确认保留正文和编辑，确认失败不绿灯', async () => {
      const handled = await invoke('experienceDraft:list', { task_id: taskA });
      assert.strictEqual(handled.ok, true);
      assert.deepStrictEqual(handled.data.items, [], '已确认和已忽略从复盘待办消失，不重新生成');
      const available = await invoke('experienceDraft:list', { task_id: taskB });
      assert.strictEqual(available.ok, true);
      assert.strictEqual(available.data.items.length, 1);
      const draft = available.data.items[0];
      assert.strictEqual(draft.source_task_id, taskB);
      assert.strictEqual(handlers.has('loop:convertDraftToExperience'), false, '旧的直接入库出口未注册');

      const body = { innerHTML: '' };
      const footer = { innerHTML: '', querySelector: () => null };
      const list = { innerHTML: '' };
      const controls = [{ disabled: false }, { disabled: false }];
      const edits = { title: { value: '复盘中确认的经验' }, action: { value: '合成建议' }, signal: { value: '' } };
      let removed = 0;
      const row = {
        querySelectorAll: () => controls,
        querySelector: (selector) => edits[selector.split('"')[1]],
        remove: () => { removed++; },
      };
      const listeners = new Map();
      let closing = false;
      const dialog = {
        classList: { contains: () => closing },
        querySelector: (selector) => selector === '.modal-body' ? body :
          selector === '.modal-footer' ? footer : selector === '.review-drafts' ? list :
          selector === '[data-review-draft="' + draft.draft_id + '"]' ? row : null,
        addEventListener: (type, fn) => listeners.set(type, fn),
      };
      let completionRequests = 0;
      let completionResponse;
      const reads = [];
      const env = loadRenderer(['src/renderer/pages/page-task-center.js'], {
        currentOperatorName: 'H14 合成用户', currentUserInfo:{id:ownerId}, currentPage:'page-task-center', _capModalVersion:1,
        document: { getElementById: (id) => id === 'globalModal' ? dialog : null },
        closeModal: () => { closing = true; },
        setTimeout() {},
        window: { api: {
          task: { getById: async () => ({ id:taskB, task_status: 'reviewing' }) },
          loop: {
            generateDeviationSummary: (id) => invoke('loop:generateDeviationSummary', id),
            completeReview: async () => { completionRequests++; return completionResponse; },
          },
          experienceDraft: {
            list: (input) => { reads.push(input.task_id); return invoke('experienceDraft:list', input); },
            confirm: (input) => invoke('experienceDraft:confirm', input),
            ignore: (input) => invoke('experienceDraft:ignore', input),
          },
        } },
      });

      await env.call('openReviewModal', taskB);
      assert.deepStrictEqual(reads, [taskB]);
      assert.match(body.innerHTML, /待确认经验草稿.*task.decideReviewDraft/);
      assert.doesNotMatch(footer.innerHTML, /review_completed/);
      const originalBody = body.innerHTML;
      env.actions['task.doCompleteReview'](taskB);
      assert.match(footer.innerHTML, /返回复盘/);
      assert.strictEqual(completionRequests, 0, '只打开确认不得提交');
      let canceled = false;
      listeners.get('keydown')({ type: 'keydown', key: 'Escape', preventDefault() { canceled = true; }, stopImmediatePropagation() {} });
      assert.strictEqual(canceled, true);
      assert.strictEqual(body.innerHTML, originalBody);
      assert.match(footer.innerHTML, /完成复盘/);

      env.actions['task.doCompleteReview'](taskB);
      completionResponse = { ok: false, errorCode: 'STATE_CONFLICT', error: '示例状态已变' };
      assert.strictEqual(await env.actions['task.confirmCompleteReview'](taskB), false);
      assert.strictEqual(closing, false);
      assert.ok(!env.toasts.some(toast => toast.type === 'success'));
      assert.strictEqual(body.innerHTML, originalBody);

      env.actions['task.doCompleteReview'](taskB);
      completionResponse = { ok: true, data: {} };
      assert.strictEqual(await env.actions['task.confirmCompleteReview'](taskB), false);
      assert.strictEqual(closing, false);
      assert.ok(!env.toasts.some(toast => toast.type === 'success'));
      assert.strictEqual(await env.actions['task.decideReviewDraft'](draft.draft_id, 'confirm'), true);
      assert.strictEqual(await env.actions['task.decideReviewDraft'](draft.draft_id, 'confirm'), false);
      assert.strictEqual(removed, 1);
      assert.match(list.innerHTML, /本任务没有待确认的经验草稿/);
      assert.strictEqual((await invoke('experienceDraft:list', { task_id: taskB })).data.count, 0);
      assert.strictEqual(db.prepare('SELECT status FROM experience_drafts WHERE id=?').get(draft.draft_id).status, 'confirmed');
      assert.strictEqual(db.prepare('SELECT experience_title FROM expert_experiences WHERE experience_code=?').get(draft.experience_code).experience_title, edits.title.value);
      env.actions['task.doCompleteReview'](taskB);
      completionResponse = { case_review_id: null, experience_drafts: [], deviation_summary:await invoke('loop:generateDeviationSummary',taskB) };
      assert.strictEqual(await env.actions['task.confirmCompleteReview'](taskB), true);
      assert.strictEqual(closing, true);
      console.log('PASS Q111 ledger-only review, no resurrection, cancel, malformed receipt, confirm once');
    });

    await test('⑩ 接线：preload 三个出口各有页面消费者、链尾、npm 脚本长度上限', async () => {
      const preload = read('src/main/preload.ts');
      const pages = ['page-dashboard.js', 'page-decision-center.js'].map(f => read('src/renderer/pages/' + f)).join('\n');
      for (const m of ['list', 'confirm', 'ignore']) {
        assert.ok(new RegExp(`experienceDraft: \\{[\\s\\S]*?${m}: \\(`).test(preload), 'preload 缺 ' + m);
        assert.ok(pages.includes(`window.api.experienceDraft.${m}(`), `出口 ${m} 无页面消费者（悬空）`);
      }
      const pkg = JSON.parse(read('package.json'));
      assert.ok(pkg.scripts['test:v68-h14-experience-draft-todo'], '单门脚本');
      const chain = pkg.scripts['test:quality-gates-v68'];
      assert.ok(chain.trimEnd().endsWith('npm run test:v68-h14-experience-draft-todo'), '接 quality-gates-v68 链尾');
      for (const [k, v] of Object.entries(pkg.scripts)) assert.ok(v.length <= 8000, `${k} 长度 ${v.length}`);
    });
  } catch (error) {
    failed++;
    console.error(error && error.stack || error);
  } finally {
    ipcMain.handle = originalHandle;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`\nH14 待确认经验草稿进驾驶舱待办：${total - failed}/${total} 通过`);
    app.exit(failed ? 1 : 0);
  }
});
