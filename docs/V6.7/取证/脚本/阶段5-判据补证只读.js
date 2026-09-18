/**
 * 阶段 5（决策闭环 T）判据补证 —— **全程只读，一行数据都不新造**。
 *
 * 背景：2026-09-18 夜负责人指出方向偏了——本轮的目的是「模拟真实使用、走通全流程」，
 * 而不是不断挖缺陷；而且「发现的问题分不清是真问题还是你引入数据造成的」。
 * 所以这一份取证刻意**不建任务、不导数据、不写任何表**，
 * 全部证据取自**已经走完全生命周期**的任务 `AT-20260918-BC9482AD`（09-18 白天跑的那条链，
 * 早于本轮任何改动），以及产品自己的只读渲染入口。
 *
 * 覆盖 `首客生产环境全链验收-计划表.md` 阶段 5 里此前没取证的几项：
 *   T4  提示词组装是否用了 `fcc` 的 `prompt_domain_block`（不是通用兜底）
 *   T8  五段式建议完整性（目标/动作/幅度/约束风险/依据）
 *   T9  证据抽屉 · 六层血缘
 *   T10 `ASSUMED` 值禁令
 *   T12 驳回是否产生结构化因果事件（DAG 门计数来源）
 *   T13 `workflow_action_logs` 落行
 *   T14 A 类执行反馈
 *   T15 降级禁令
 *
 * 用法（仓库根目录）：node docs/V6.7/取证/脚本/阶段5-判据补证只读.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'stage5-criteria-readonly.json');
const TASK_CODE = process.env.TASK_CODE || 'AT-20260918-BC9482AD';
const rec = { startedAt: new Date().toISOString(), 任务: TASK_CODE, 只读: true, pageErrors: [], 判据: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

/** 主进程侧只读取证：查库 + 调产品自己的只读渲染入口。全程不写任何表。 */
const probe = (app, taskCode) => app.evaluate(async (_electron, code) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const has = (n) => !!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", n);
  const task = one('SELECT * FROM analysis_tasks WHERE task_code=?', code);
  if (!task) throw new Error('取证任务不存在：' + code);

  // ── T4：提示词组装。用产品自己的渲染服务渲一次，看 fcc 的领域块在不在正文里。
  //    渲染是纯函数，不落库；只读取证到此为止，不发送。
  const t4 = { prompt_template_code: null, 领域块入库长度: null, 领域块进了提示词: null, 错: null };
  try {
    const audit = one('SELECT prompt_template_code,prompt_template_version,rendered_prompt_hash FROM external_call_audits WHERE task_id=? ORDER BY id DESC LIMIT 1', task.id);
    t4.prompt_template_code = audit ? audit.prompt_template_code : null;
    t4.prompt_template_version = audit ? audit.prompt_template_version : null;
    t4.rendered_prompt_hash = audit ? audit.rendered_prompt_hash : null;
    const domain = one('SELECT prompt_domain_block AS b FROM process_defs WHERE process_code=?', task.process_code);
    t4.领域块入库长度 = domain && domain.b ? domain.b.length : 0;
    // ⚠ `getTaskDetail` 在 **processRepository** 上，不在 taskRepository（探针猜错过一次）。
    const procRepo = req(p.join(ap, 'dist', 'repositories', 'process-repository')).processRepository;
    const render = req(p.join(ap, 'dist', 'services', 'prompt-rendering-service')).promptRenderingService;
    const detail = procRepo.getTaskDetail ? procRepo.getTaskDetail(task.id) : null;
    // ⚠ `prompt_template_versions` 的外键是 **template_code**，不是 template_id（探针第一版猜错过一次）。
    const ver = one('SELECT * FROM prompt_template_versions WHERE template_code=? ORDER BY version_no DESC LIMIT 1',
      t4.prompt_template_code || 'current_optimization');
    if (detail && ver) {
      const out = render.renderTemplate(ver, detail);
      const body = [out && out.system_text, out && out.user_text].filter(Boolean).join('\n');
      t4.渲染长度 = body.length;
      const head = (domain && domain.b) ? domain.b.slice(0, 40) : '';
      t4.领域块进了提示词 = !!head && body.includes(head);
      t4.领域块片段 = head;
    } else {
      t4.错 = '拿不到 taskDetail 或模板版本：detail=' + !!detail + ' ver=' + !!ver;
    }
  } catch (e) { t4.错 = String((e && e.message) || e); }

  // ── T8：五段式完整性（逐条列出，不做汇总判断）
  const recs = all('SELECT id,recommendation_code,goal_text,action_target_code,action_direction,'
    + 'suggested_range_min,suggested_range_max,unit,constraint_notes,risk_notes,'
    + 'evidence_rules_json,evidence_experiences_json,evidence_cases_json,evidence_fields_json,'
    + 'model_reasoning_summary,source_provider_id,source_model_name,expert_decision_status,'
    + 'rejection_tags_json FROM recommendations WHERE task_id=? ORDER BY id', task.id);
  const t8 = recs.map(r => ({
    建议: r.recommendation_code,
    目标: !!r.goal_text,
    动作: !!(r.action_target_code && r.action_direction),
    幅度: r.suggested_range_min != null && r.suggested_range_max != null,
    约束: !!r.constraint_notes,
    风险: !!r.risk_notes,
    依据: { 规则: !!r.evidence_rules_json, 经验: !!r.evidence_experiences_json, 案例: !!r.evidence_cases_json, 字段: !!r.evidence_fields_json, 推理: !!r.model_reasoning_summary },
    来源模型: r.source_model_name, 决策: r.expert_decision_status,
  }));

  // ── T10：ASSUMED 值禁令。看运行模式 + 任务里有没有 ASSUMED 口径的值。
  const t10 = { runtime_mode: null, assumed命中: null, 说明: null };
  try {
    const prof = has('system_runtime_profiles') ? one('SELECT * FROM system_runtime_profiles ORDER BY rowid DESC LIMIT 1') : null;
    t10.runtime_mode = prof ? (prof.runtime_mode || prof.mode || JSON.stringify(prof).slice(0, 80)) : null;
    const hits = [];
    for (const [t, c] of [['task_process_metric_values', 'data_source'], ['task_product_result_values', 'data_source'], ['task_raw_material_metric_values', 'data_source']]) {
      const cols = all('PRAGMA table_info(' + t + ')').map(x => x.name);
      if (!cols.includes(c)) continue;
      const n = one('SELECT COUNT(*) n FROM ' + t + " WHERE task_id=? AND UPPER(COALESCE(" + c + ",''))='ASSUMED'", task.id).n;
      if (n > 0) hits.push({ 表: t, 行: n });
    }
    t10.assumed命中 = hits;
  } catch (e) { t10.说明 = String((e && e.message) || e); }

  // ── T12：驳回 → 结构化因果事件 → DAG 门计数
  const t12 = { 驳回条数: recs.filter(r => r.expert_decision_status === 'rejected').length, 带原因标签: recs.filter(r => r.rejection_tags_json).length };
  try {
    const derived = req(p.join(ap, 'dist', 'services', 'derived-metric-service'));
    if (typeof derived.deriveDagEvidenceSummary === 'function') {
      t12.dag = derived.deriveDagEvidenceSummary(db, task.process_code);
    } else { t12.dag = '没有 deriveDagEvidenceSummary 导出'; }
  } catch (e) { t12.dag = '读取失败：' + String((e && e.message) || e); }

  // ── T13：workflow_action_logs
  const t13 = has('workflow_action_logs')
    ? all("SELECT entity_type,entity_id,action,from_status,to_status,actor_name,created_at FROM workflow_action_logs"
      + " WHERE (entity_type='task' AND entity_id=?) OR (entity_type='recommendation' AND entity_id IN (SELECT id FROM recommendations WHERE task_id=?))"
      + ' ORDER BY id', task.id, task.id)
    : '表不存在';

  // ── T14：A 类执行反馈
  const fbCols = all('PRAGMA table_info(execution_feedbacks)').map(x => x.name);
  const t14 = {
    本任务反馈: all('SELECT id,sample_class,feedback_user,feedback_time FROM execution_feedbacks WHERE task_id=?', task.id),
    全库A类条数: fbCols.includes('sample_class') ? one("SELECT COUNT(*) n FROM execution_feedbacks WHERE sample_class='A'").n : '无 sample_class 列',
    全库反馈条数: one('SELECT COUNT(*) n FROM execution_feedbacks').n,
  };

  return { task: { id: task.id, task_code: task.task_code, task_status: task.task_status, process_code: task.process_code }, t4, t8, t10, t12, t13, t14 };
}, taskCode);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);

    const facts = await probe(app, TASK_CODE);
    Object.assign(rec.判据, facts);
    save();

    // ── T9：证据抽屉 · 六层血缘。只打开抽屉读文本，不点任何写动作。
    await lib.gotoPage(win, 'page-decision-center');
    await win.waitForTimeout(4000);
    rec.判据.t9 = await win.evaluate(async (taskId) => {
      const out = { 入口: null, 抽屉文本: null, 命中层: [], 错: null };
      try {
        // 证据抽屉的公开入口是 `window.EvidenceDrawer.open({entityType, entityId})`。
        const drawer = window.EvidenceDrawer;
        out.入口 = drawer ? Object.keys(drawer) : null;
        // ⚠ 这条 IPC 直接回数组，**不是** IpcResult 信封（第一版按 res.ok 取，拿到的恒是空数组）。
        const res = await window.api.recommendation.listByTask(taskId);
        const rows = Array.isArray(res) ? res : ((res && Array.isArray(res.data)) ? res.data : []);
        out.应答形态 = Array.isArray(res) ? 'array' : (res && typeof res === 'object' ? Object.keys(res).slice(0, 6) : typeof res);
        out.建议数 = rows.length;
        // ⚠ 这里曾留着上一版的 `typeof fn === 'function'`，而 `fn` 已经不再声明——
        //   `typeof` 对未声明标识符不抛错，于是整段**静默跳过**，产物里只是少了一个键。
        //   凡是「条件没成立就整段不执行」的探针，都要把"为什么没执行"显式记下来。
        if (!drawer || typeof drawer.open !== 'function') { out.错 = '拿不到 EvidenceDrawer.open'; }
        else if (!rows.length) { out.错 = '该任务没有建议，抽屉无从打开'; }
        else {
          // ⚠ 证据抽屉是按 **task_field** 下钻的（`page-decision-center.js` 用的就是
          //   `entityType:'task_field', entityId: taskId+'::'+field_code`），不是按 recommendation。
          //   第一版探针传 `recommendation` 拿到「暂无血缘记录」——那是**探针用错实体**，
          //   差一点被记成产品缺陷。取实体类型要照抄产品自己的调用处，别猜。
          const fieldCode = (() => {
            try {
              const ev = JSON.parse(rows.find(r => r.evidence_fields_json)?.evidence_fields_json || '[]');
              return Array.isArray(ev) && ev[0] ? ev[0].field_code : (rows[0].action_target_code || null);
            } catch { return rows[0].action_target_code || null; }
          })();
          out.下钻实体 = { entityType: 'task_field', entityId: taskId + '::' + fieldCode, fieldCode };
          out.证据模型 = typeof drawer.buildEvidenceModel === 'function'
            ? await drawer.buildEvidenceModel({ entityType: 'task_field', entityId: taskId + '::' + fieldCode, fieldCode })
            : '没有 buildEvidenceModel';
          await drawer.open({ entityType: 'task_field', entityId: taskId + '::' + fieldCode, fieldCode });
          await new Promise(r => setTimeout(r, 3000));
          const host = document.querySelector('.gw-drawer, .evidence-drawer, #globalModal, [class*="drawer"]');
          out.抽屉容器 = host ? (host.className || host.id) : null;
          out.抽屉文本 = host ? (host.innerText || '').replace(/\s+/g, ' ').slice(0, 1200) : null;
          for (const layer of ['规则', '经验', '案例', 'ML', '预测', '原始', '血缘', '字段']) {
            if (out.抽屉文本 && out.抽屉文本.includes(layer)) out.命中层.push(layer);
          }
        }
      } catch (e) { out.错 = String((e && e.message) || e); }
      return out;
    }, facts.task.id);
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
