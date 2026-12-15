'use strict';

/**
 * V6.3 Q1：页面图谱常量、事件绑定、数据正确性与认证安全领域（SMR2/SMF1/SMF2/SMF3）。
 */
async function runPageAuthSafety({
  R, path, fs, db, crypto, settingsRepo, taskRepo, recommendRepo,
  section, t, skip, assert, assertEq,
}) {
  section('SMR2 page-process-graph 节点类型常量抽取 (R2)');
  {
    const pgSrc   = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
    const ntSrc   = fs.readFileSync(path.join(R, 'src/renderer/pages/pg-node-types.js'), 'utf8');
    const idxSrc  = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');

    await t('R2-1 pg-node-types.js 包含全部六个常量定义', () => {
      assert(ntSrc.includes('var _PG_NODE_SHAPES'), 'pg-node-types 应含 _PG_NODE_SHAPES');
      assert(ntSrc.includes('var _PG_NODE_TYPE_LABELS'), 'pg-node-types 应含 _PG_NODE_TYPE_LABELS');
      assert(ntSrc.includes('var _PG_NODE_TYPE_COLORS'), 'pg-node-types 应含 _PG_NODE_TYPE_COLORS');
      assert(ntSrc.includes('var _PG_CYCLE_CAPABLE_TYPES'), 'pg-node-types 应含 _PG_CYCLE_CAPABLE_TYPES');
      assert(ntSrc.includes('var _PG_STENCIL_GROUPS'), 'pg-node-types 应含 _PG_STENCIL_GROUPS');
      assert(ntSrc.includes('var _PG_EDGE_COLORS'), 'pg-node-types 应含 _PG_EDGE_COLORS');
    });
    await t('R2-2 page-process-graph.js 已移除六个常量声明', () => {
      ['var _PG_NODE_SHAPES', 'var _PG_NODE_TYPE_LABELS', 'var _PG_NODE_TYPE_COLORS',
       'var _PG_CYCLE_CAPABLE_TYPES', 'var _PG_STENCIL_GROUPS', 'var _PG_EDGE_COLORS'].forEach(s => {
        assert(!pgSrc.includes(s), `page-process-graph 不应再含 ${s} 声明`);
      });
    });
    await t('R2-3 图谱运行时按依赖顺序声明 pg-node-types.js', () => {
      // G4 将整个 X6 栈移出首屏；顺序契约改由 app.js 的 page runtime registry 保证。
      const appSrc = fs.readFileSync(path.join(R, 'src/renderer/app.js'), 'utf8');
      const ntIdx = appSrc.indexOf("'pages/pg-node-types.js'");
      const pgIdx = appSrc.indexOf("'pages/page-process-graph.js'");
      assert(ntIdx !== -1, '图谱路由运行时应含 pg-node-types.js');
      assert(pgIdx !== -1, '图谱路由运行时应含 page-process-graph.js');
      assert(ntIdx < pgIdx, 'pg-node-types.js 应在 page-process-graph.js 之前按序加载');
    });
    await t('R2-4 page-process-graph.js 仍保留 window.pg* 全局 API 兼容（不破坏已有接口）', () => {
      assert(pgSrc.includes('window.pgToggleFlowAnim'), '仍含 pgToggleFlowAnim');
      assert(pgSrc.includes('window.pgEnterEditMode'), '仍含 pgEnterEditMode');
      assert(pgSrc.includes('window.pgSaveChanges'), '仍含 pgSaveChanges');
      assert(pgSrc.includes('window.pgZoomIn'), '仍含 pgZoomIn');
    });
  }

  // ══ SMF1 最终源码审查：R3 事件绑定语义补漏 ════════════════════════════════
  section('SMF1-V52 R3 事件绑定语义补漏');
  {
    const mlPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-ml-monitor.js'), 'utf8');
    const auditPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-audit-center.js'), 'utf8');
    const graphPage = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
    const designLint = fs.readFileSync(path.join(R, 'scripts/design-lint.js'), 'utf8');

    await t('F1-1 采样建议建任务入口按 R18 移除，且不得复活遗留 URL 解码（V6.8 S2-3，2026-09-30）', () => {
      // 原断言守采样建议「建任务」回调的备注传递；R18 起该研究入口整段删除。
      assert(!mlPage.includes('mlSamplingCreateTask'), 'R18：模型治理页不应再有采样建议建任务入口');
      assert(!mlPage.includes('decodeURIComponent(noteEnc)'), '不得继续 URL 解码 gwOnArg 已还原的备注');
    });
    await t('F1-2 审计段控使用 data-* 固定事件委托，不拼接动态函数名', () => {
      assert(auditPage.includes('data-audit-seg-action='), '段控按钮应声明固定 data action');
      assert(auditPage.includes("action === 'classification'"), '委托器应白名单分级动作');
      assert(auditPage.includes("action === 'desens-level'"), '委托器应白名单脱敏等级动作');
      assert(!auditPage.includes("onclick=\"' + fnName"), '不得拼接动态函数名');
    });
    await t('F1-3 图谱 inspector 事件参数使用原始 nodeId，HTML id 单独转义', () => {
      // P1-4 迁移后本页改用 gwAction 事件委托（data-action，基建自带属性转义），不再需要
      // gwOnArg 内联编码；断言改为核对 gwAction.on 调用传的是原始 nodeId 变量本身，而非
      // 已 HTML 转义的 safeId（原 bug 正是把 safeId 误当业务参数传下去）。
      assert(graphPage.includes('function _pgInspectorAreaSelectHtml(currentVal, isEditing, nodeId)'), '区域 builder 应接收原始 nodeId');
      assert(graphPage.includes("gwAction.on('change', 'pg.onAreaSelectChange', nodeId)"), '区域事件应传原始 nodeId');
      assert(graphPage.includes('function _pgInspectorClassSelectHtml(currentClass, currentAttrsJson, isEditing, nodeId)'), '类目 builder 应接收原始 nodeId');
      assert(!graphPage.includes("gwAction.on('change', 'pg.onAreaSelectChange', safeId)"), '不得把已 HTML 转义的 safeId 再作为业务参数');
    });
    await t('F1-4 design-lint 登记动态完整 handler 并纳入增量门', () => {
      assert(designLint.includes('RE_DYNAMIC_EVENT_HANDLER'), '门禁应扫描动态完整 handler');
      assert(designLint.includes('dynamicInlineHandler: findings.dynamicInlineHandler.length'), '动态 handler 计数应进入 actualCounts');
      const baseline = JSON.parse(fs.readFileSync(path.join(R, 'scripts/design-lint-baseline.json'), 'utf8'));
      assertEq(baseline.counts.dynamicInlineHandler, 0, '动态完整 handler 基线必须清零');
    });
  }

  // ══ SMF2 最终源码审查：任务删除与设置/导出 schema 对齐 ════════════════════
  section('SMF2-V52 数据正确性闭环');
  {
    const taskRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/task-repository.ts'), 'utf8');
    const settingsRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/settings-repository.ts'), 'utf8');
    const processRepoSrc = fs.readFileSync(path.join(R, 'src/repositories/process-repository.ts'), 'utf8');
    const cdpExportSrc = fs.readFileSync(path.join(R, 'src/services/cdp-export-service.ts'), 'utf8');
    const systemIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');

    await t('F2-1 删除链路使用真实 recommendations/execution_feedbacks 表并覆盖快照与相似度', () => {
      // ⚠ V6.7 J76 改判：原来四条断言查的是 `taskRepoSrc.includes("['recommendations', 'task_id']")`
      //   ——即**源码里那张硬编码平铺清单的字面量**。那张清单本身就是 J76 的根因
      //   （实机库实测它漏了 9 张已声明外键的表），现已改为从 schema 现算。
      //   守字符串的断言随之失守，但**能力一点没少**：同节的 F2-2 真删一遍、不留 FK 孤儿，照常绿。
      //   所以这里换成查**实际生效的删除计划**——比查源码文本严，不是松：
      //   源码里写着表名但计划没发语句，照样红。
      if (!db) return skip('F2-1 依赖 db');
      const { resolveTaskCascadePlan } = require(path.join(R, 'dist/repositories/task-cascade-policy'));
      const covered = new Set(resolveTaskCascadePlan(db).ops.map((op) => `${op.table}.${op.column}`));
      assert(covered.has('recommendations.task_id'), '级联删除应包含 recommendations');
      assert(covered.has('execution_feedbacks.task_id'), '级联删除应包含 execution_feedbacks');
      assert(covered.has('decision_snapshots.task_id'), '级联删除应包含 decision_snapshots');
      assert(covered.has('task_similarity_cache.source_task_id') && covered.has('task_similarity_cache.similar_task_id'),
        '级联删除应覆盖相似度双向引用');
      assert(!taskRepoSrc.includes('task_recommendations'), '不得再引用不存在的 task_recommendations');
      assert(!taskRepoSrc.includes('task_feedbacks'), '不得再引用不存在的 task_feedbacks');
    });
    await t('F2-2 强制删除含建议、反馈、快照、案例和相似度的任务不留 FK 孤儿', () => {
      if (!db || !taskRepo || !recommendRepo) return skip('F2-2 依赖缺失');
      const stamp = Date.now();
      const a = taskRepo.createTask({ task_name:'F2 删除源', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'F2', target_summary:'delete' });
      const b = taskRepo.createTask({ task_name:'F2 删除相似', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'F2', target_summary:'similar' });
      recommendRepo.saveRecommendations(a.id, [{ recommendation_code:'F2_REC_'+stamp, recommendation_type:'process_param', goal_type:'target_achievement', goal_text:'t', action_target_type:'metric', action_target_code:'F2_X', action_target_name:'F2指标', action_direction:'hold', suggested_range_min:1, suggested_range_max:2, unit:'-', priority_level:1, risk_level:'low', model_reasoning_summary:'t', confidence_level:'medium' }]);
      const rec = recommendRepo.listRecommendationsByTask(a.id)[0];
      recommendRepo.saveExecutionFeedback({ task_id:a.id, recommendation_id:rec.id, actual_execution_note:'t', actual_result_summary:'t', feedback_user:'F2' });
      db.prepare('INSERT INTO decision_snapshots (snapshot_id, task_id) VALUES (?,?)').run('F2_SNAP_'+stamp, a.id);
      db.prepare("INSERT INTO case_reviews (linked_task_id, case_code, case_name, case_type, result_summary) VALUES (?,?,?,?,?)").run(a.id, 'F2_CASE_'+stamp, 'F2案例', 'test', 'ok');
      db.prepare('INSERT INTO task_similarity_cache (source_task_id, similar_task_id, similarity_score) VALUES (?,?,?)').run(a.id, b.id, 0.9);
      const sha = '0'.repeat(64);
      db.prepare("INSERT INTO task_analysis_enrichments (task_id, kind, input_sha256, status, reason_code, computed_at) VALUES (?,?,?,?,?,datetime('now'))").run(a.id, 'reverse_optimization', sha, 'SKIPPED', 'TEST');
      db.prepare("INSERT INTO task_analysis_enrichments (task_id, kind, input_sha256, status, reason_code, computed_at) VALUES (?,?,?,?,?,datetime('now'))").run(b.id, 'reverse_optimization', sha, 'SKIPPED', 'TEST');
      const preview = taskRepo.previewDeleteImpact(a.id);
      assertEq(preview.unlabeled.length, 0, '删除前预览不得存在未登记人语名称的表');
      assert(preview.deletes.some(r => r.table === 'task_analysis_enrichments' && r.count === 1), '删除前预览应统计后台增强证据');
      const deleted = taskRepo.deleteTaskWithCascade(a.id);
      assert(deleted.success, '强制删除应成功');
      assertEq(taskRepo.getTaskById(a.id), null, '主任务应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM recommendations WHERE task_id=?').get(a.id).c, 0, '建议应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM execution_feedbacks WHERE task_id=?').get(a.id).c, 0, '反馈应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM decision_snapshots WHERE task_id=?').get(a.id).c, 0, '快照应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM case_reviews WHERE linked_task_id=?').get(a.id).c, 0, '案例应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM task_similarity_cache WHERE source_task_id=? OR similar_task_id=?').get(a.id, a.id).c, 0, '相似度双向引用应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM task_analysis_enrichments WHERE task_id=?').get(a.id).c, 0, '被删任务的后台增强证据应删除');
      assertEq(db.prepare('SELECT COUNT(*) AS c FROM task_analysis_enrichments WHERE task_id=?').get(b.id).c, 1, '其他任务的后台增强证据不得受影响');
    });
    await t('F2-3 设置读取统一 app_settings.setting_key/setting_value 契约', () => {
      assert(settingsRepoSrc.includes('return this.get(key);'), 'getSetting 应复用正确 get');
      assert(processRepoSrc.includes("SELECT setting_value FROM app_settings WHERE setting_key = 'mad_sanity_k'"), 'MAD 设置应使用真实列名');
      if (settingsRepo) { settingsRepo.set('F2_settings_key', 'ok'); assertEq(settingsRepo.getSetting('F2_settings_key'), 'ok', 'getSetting 应实际可读'); }
    });
    await t('F2-4 CDP ML 摘要查询真实 ml_prediction_results.computed_at', () => {
      assert(cdpExportSrc.includes('FROM ml_prediction_results'), 'CDP 应查询真实预测表');
      assert(cdpExportSrc.includes('ORDER BY computed_at DESC'), 'CDP 应按真实时间列排序');
      assert(!cdpExportSrc.includes('task_ml_predictions'), '不得查询不存在的 task_ml_predictions');
    });
    await t('F2-5 清库映射不再含已废弃表名，并按任务子表→主表顺序', () => {
      ['task_raw_material_values', 'task_cycle_associations', 'dpo_pairs', 'external_call_logs', 'backup_records'].forEach(name => assert(!systemIpcSrc.includes("'" + name + "'"), '清库映射不得包含 ' + name));
      assert(systemIpcSrc.indexOf("'task_raw_material_metric_values'") < systemIpcSrc.lastIndexOf("'analysis_tasks'"), '任务子表必须先于主表删除');
      assert(systemIpcSrc.includes('clearSelected = db.transaction'), '清库必须在事务中执行');
    });
  }

  // ══ SMF3 最终源码审查：认证与启动硬边界 ════════════════════════════════════
  section('SMF3 认证与启动安全边界 (V5.2 F3)');
  {
    const authGateSrc = fs.readFileSync(path.join(R, 'src/main/ipc-auth-gate.ts'), 'utf8');
    const authIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/auth.ts'), 'utf8');
    const bootstrapSrc = fs.readFileSync(path.join(R, 'src/main/bootstrap.ts'), 'utf8');
    const indexSrc = fs.readFileSync(path.join(R, 'src/main/index.ts'), 'utf8');

    await t('F3-1 登录前白名单不再放行整个 auth:/setting: 命名空间', () => {
      assert(!authGateSrc.includes("['auth:', 'window:', 'setting:']"), '不得使用 auth/setting 前缀全放行');
      assert(authGateSrc.includes("'auth:login'"), '登录通道应在精确白名单');
      assert(authGateSrc.includes("'auth:createInitialAdmin'"), '首装管理员通道应在精确白名单');
      assert(!authGateSrc.includes("'setting:'"), '设置写通道不得在登录前开放');
    });
    await t('F3-2 许可证导入/吊销必须管理员授权', () => {
      const imp = authIpcSrc.slice(authIpcSrc.indexOf("ipcMain.handle('auth:importLicense'"), authIpcSrc.indexOf("ipcMain.handle('auth:revokeLicense'"));
      const rev = authIpcSrc.slice(authIpcSrc.indexOf("ipcMain.handle('auth:revokeLicense'"), authIpcSrc.indexOf("ipcMain.handle('auth:getMachineFingerprint'"));
      assert(imp.includes('ctx.requireAdmin()'), '导入许可证必须 requireAdmin');
      assert(rev.includes('ctx.requireAdmin()'), '吊销许可证必须 requireAdmin');
    });
    await t('F3-2b 全局图谱/行业包/系统 Capability 仅管理员可申请', () => {
      assert(authIpcSrc.includes('ADMIN_ONLY_CAPABILITY_OPS'), '应定义管理员专属 capability 集合');
      ['graph.edit', 'graph.reset', 'pack.import', 'collab.import', 'demo.manage', 'setting.clearDatabase'].forEach(op => assert(authIpcSrc.includes("'" + op + "'"), '管理员集合应包含 ' + op));
      assert(authIpcSrc.includes("ADMIN_ONLY_CAPABILITY_OPS.has(op) && cu.role !== 'admin'"), '签发前应硬校验管理员角色');
    });
    await t('F3-3 PBKDF2 旧密码不再生成未知随机管理员密码', () => {
      assert(authIpcSrc.includes("} else if (hashV1)"), '应存在 PBKDF2 单独迁移分支');
      assert(authIpcSrc.includes("legacy_password_reset_required"), '应登记管理员重设密码要求');
      assert(!authIpcSrc.includes("hashPassword(crypto.randomBytes(16).toString('hex'))"), '不得生成用户未知的随机密码');
    });
    await t('F3-4 数据库初始化失败会阻断窗口与 IPC 注册', () => {
      assert(bootstrapSrc.includes('export function bootstrapApp(): boolean'), 'bootstrap 应返回启动结果');
      assert(bootstrapSrc.includes('return false;'), '数据库初始化失败应返回 false');
      assert(indexSrc.includes('if (!bootstrapApp())'), 'index 应检查 bootstrap 结果');
      // R61 就地升级：原断言守的是"有没有弹框"，弹框里只有一句结论时现场照样取不到证据。
      // 现在守的是"弹的这一框可不可诊断"——出口统一、且错误详情取自 bootstrap 的真实失败阶段。
      assert(indexSrc.includes("reportStartupFailure('工智策启动失败'"), '失败应显示明确错误（阶段+原文+日志路径）');
      assert(indexSrc.includes('getLastBootstrapFailure()'), '错误详情必须取自 bootstrap 的失败阶段，不得自编一句');
      assert(!/dialog\.showErrorBox\(/.test(indexSrc), 'index.ts 不得直接调 showErrorBox：那条路径漏掉阶段与路径');
      assert(indexSrc.indexOf('if (!bootstrapApp())') < indexSrc.indexOf('registerAllIpcHandlers(ctx)'), '失败检查必须早于 IPC 注册');
    });
    await t('V5.6-F2/F3 高风险策略与可信操作者均由主进程落实', () => {
      const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
      ['backup:restore', 'setting:setMultiple', 'rule:saveExpressionRule', 'model:setDefaultProvider', 'prompt:activateVersion', 'industrialLimits:upsert', 'pack:import'].forEach(ch => {
        assert(caps.IPC_POLICIES[ch]?.capabilityOp, `${ch} 必须声明 step-up capability`);
      });
      const modelSrc = fs.readFileSync(path.join(R, 'src/main/ipc/model.ts'), 'utf8');
      const auditSrc = fs.readFileSync(path.join(R, 'src/main/ipc/audit.ts'), 'utf8');
      assert(modelSrc.includes('const operatorName = actorName()'), '模型调用操作者必须来自 ctx.currentUser');
      assert(auditSrc.includes('const actorName = (): string'), '审计写入必须有会话操作者解析器');
      assert(!modelSrc.includes('callExternalModel(taskId, _operatorName)'), '不得把 renderer 操作者传入外部模型服务');
    });
  }
}

module.exports = { run: runPageAuthSafety };

