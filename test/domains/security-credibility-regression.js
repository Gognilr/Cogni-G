'use strict';

/**
 * V6.3 Q1：安全、可信度与 ML 输入完整率回归测试域（S58/SGX/SHB/SGX6）。
 */
async function runSecurityCredibilityRegression({
  R, path, fs, db, dbMod, taskRepo, processRepo, recommendRepo, TaskStatus, graphRepo, mlBridge, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr, economicsOnline,
}) {
  // ── V5.8 R1–R13 安全/可信度回归 ──────────────────────────────────────────
  section('S58 V5.8 R1–R13 安全与可信度整改');
  {
    const src = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
    await t('S58-1 设备区域级联删除中断时完整回滚', () => {
      const task = taskRepo.createTask({ task_name:'S58-R1', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'rollback' });
      const area = db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES (?,?,?,?)').run(task.id,'S58A','S58A',1);
      const areaId = Number(area.lastInsertRowid);
      db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)').run(task.id,areaId,'S58S','S58S',1);
      db.exec("CREATE TRIGGER s58_abort_stage_delete BEFORE DELETE ON task_process_stages WHEN OLD.task_device_area_id = " + areaId + " BEGIN SELECT RAISE(ABORT, 's58 injected failure'); END");
      let threw = false;
      try { processRepo.deleteTaskDeviceArea(areaId); } catch (_) { threw = true; }
      db.exec('DROP TRIGGER s58_abort_stage_delete');
      assert(threw, '注入删除失败必须向上抛出');
      assertNotNull(db.prepare('SELECT id FROM task_device_areas WHERE id=?').get(areaId), '父区域必须回滚保留');
      assertNotNull(db.prepare('SELECT id FROM task_process_stages WHERE task_device_area_id=?').get(areaId), '子工段必须回滚保留');
    });
    await t('S58-2 OCR 授权一次性消费、跨窗口隔离并校验文件签名', () => {
      const { OcrFileApprovalRegistry, isSupportedImageSignature } = require(path.join(R,'dist/main/ocr-file-policy'));
      const registry = new OcrFileApprovalRegistry();
      registry.approve(7, 'C:/tmp/a.png', 1000);
      assert(!registry.consume(8, 'C:/tmp/a.png', 1001), '其它窗口不得消费授权');
      assert(registry.consume(7, 'C:/tmp/a.png', 1001), '签发窗口应可消费');
      assert(!registry.consume(7, 'C:/tmp/a.png', 1002), '授权只能消费一次');
      assert(isSupportedImageSignature(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), '.png'), '合法 PNG 签名应通过');
      assert(!isSupportedImageSignature(Buffer.from('not-image'), '.png'), '伪装扩展名必须拒绝');
      assert(!src('src/renderer/pages/page-task-data-editor.js').includes('_ocrPickImageFile'), 'renderer 不得再打开第二个文件选择器');
    });
    await t('S58-3 登录用户名限流器有容量上限和 TTL', () => {
      const { BoundedKeyedRateLimiter } = require(path.join(R,'dist/main/utils/bounded-keyed-rate-limiter'));
      const keyed = new BoundedKeyedRateLimiter(3, 1000, 5, 60000);
      keyed.tryRemoveToken('a', 1); keyed.tryRemoveToken('b', 2); keyed.tryRemoveToken('c', 3); keyed.tryRemoveToken('d', 4);
      assertEq(keyed.size(), 3, '随机用户名不得让 limiter 集合无界增长');
      keyed.tryRemoveToken('e', 2000);
      assertEq(keyed.size(), 1, '过期用户名 limiter 应被清理');
      const s = src('src/main/ipc/auth.ts');
      assert(s.includes('hashPassword(password)') && s.includes('unknown_username'), '未知用户名 Argon2 与失败审计链路缺失');
    });
    await t('S58-4 脱敏词典损坏安全失败并写审计', () => {
      const s = src('src/services/desensitization-pipeline.ts');
      assert(s.includes('DESENSITIZATION_CONFIG_INVALID') && s.includes('阻断外发'), '敏感词词典损坏不得静默回退');
    });
    await t('S58-5 缺 ML 数据持久化 determinate=0 与未评估原因', () => {
      const { ruleEngineService } = require(path.join(R,'dist/services/rule-engine-service'));
      const task = taskRepo.createTask({ task_name:'S58-R5', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'indeterminate' });
      const result = ruleEngineService.checkMLOutput(task.id, null);
      assertEq(result.passed, false); assertEq(result.determinate, false);
      const row = db.prepare("SELECT determinate,summary FROM rule_check_logs WHERE task_id=? AND check_stage='first' ORDER BY id DESC LIMIT 1").get(task.id);
      assertEq(row.determinate, 0); assert(String(row.summary).includes('无ML预测数据'), '审计必须保存未评估原因');
    });
    await t('S58-6 CAS 竞争写入返回冲突且不覆盖胜者状态', () => {
      const task = taskRepo.createTask({ task_name:'S58-R6', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S58', target_summary:'cas' });
      const won = taskRepo.compareAndSetTaskStatus(task.id, TaskStatus.DRAFT, TaskStatus.READY_FOR_REVIEW);
      const lost = taskRepo.compareAndSetTaskStatus(task.id, TaskStatus.DRAFT, TaskStatus.CALLING_MODEL);
      assertNotNull(won); assertEq(lost, null); assertEq(taskRepo.getTaskById(task.id).task_status, TaskStatus.READY_FOR_REVIEW);
    });
    await t('S58-7 经济价格表不再将 JSON.stringify 拼接进 onclick', () => {
      const s = src('src/renderer/pages/page-economics-center.js');
      assert(s.includes('data-econ-action') && !s.includes("onclick=\"_econEditPrice(' + JSON.stringify"), '价格操作必须使用事件委托和 data 属性');
      assert(src('docs/V5.8/PLAN-体验整改实施方案.md').includes('CSP 分段收敛'), '方案必须记录 CSP 分段收敛门槛');
    });
    await t('S58-8 高成本 OCR/What-if/本地融合具备风险分级限流', () => {
      assert(src('src/main/ipc/ocr.ts').includes('sensitiveIpcLimiter') && src('src/main/ipc/econ.ts').includes('高成本 What-if') && src('src/main/ipc/phase8.ts').includes('本地融合请求'), '高成本 IPC 限流缺失');
    });
    await t('S58-9 图谱依赖错误审计失败不掩盖原错误', () => {
      const s = src('src/services/external-model-call-service.ts');
      assert(s.includes('GRAPH_QUERY_FAILED') && s.includes('审计写入失败'), '图谱查询失败的审计降级链路缺失');
    });
    await t('S58-10 What-if 与本地报告携带正式性和语言契约', () => {
      const pdf = src('src/services/audit-pdf-service.ts');
      assert(src('src/services/whatif-service.ts').includes('formal_status') && src('src/services/local-report-service.ts').includes("language?: 'zh' | 'en'"), '正式性或语言契约缺失');
      assert(pdf.includes('DRAFT / NOT FORMAL') && pdf.includes('calc_status') && pdf.includes('Section 4  Rule evaluation'), '审计 PDF 必须标识草稿并展示规则未评估状态');
    });
    await t('S58-11 图谱设备翻译与驳回编号、目录及显示一致', async () => {
      const s = src('src/renderer/pages/page-process-graph.js');
      assert(s.includes('t(cls.class_name)') && s.includes('escapeHtml(t(c.class_name))') && s.includes("_pgLegendItem('#F59E0B', 'dashed'"), '设备类显示与线型必须使用翻译/稳定 code');
      // Q073：抽屉携带的是展示镜像。以编号为准，不能用翻译或伪造文案覆盖主进程目录。
      const { normalizeRejectionTags } = require(path.join(R,'dist/shared/contracts/rejection-reasons'));
      const selected = {value:'equipment.capacity',dataset:{label:'伪造',category:'错误类别'}};
      const ui = require('../helpers/renderer-vm').loadRenderer(['src/renderer/pages/page-decision-center.js'],{
        t:key=>'EN:'+key, document:{querySelectorAll:()=>[selected]},
      });
      let raw;
      ui.context.closeRejectionDrawer = ()=>{};
      ui.context._doDecideRec = (id,status,value,tags)=>{ if(id===7 && status==='rejected') raw=tags; };
      await ui.call('_submitRejectionDrawer',7,false);
      const tags = JSON.parse(normalizeRejectionTags(raw));
      assert(tags.length===1 && tags[0].id===selected.value && tags[0].category==='设备限制' &&
        tags[0].label==='设备产能受限','新写入必须按编号从目录取值');
      const badges = ui.call('_renderRejectionTagBadges', raw);
      assert(badges.includes('EN:设备产能受限') && !badges.includes('伪造'),'展示必须按编号翻译');
      require('node:assert/strict').throws(()=>normalizeRejectionTags(JSON.stringify([{...tags[0],id:'unknown'}])),/编号/);
    });
    await t('S58-12 审计 PDF 与本地报告可接收语言参数', () => {
      assert(src('src/services/audit-pdf-service.ts').includes("language: 'zh' | 'en'") && src('src/main/ipc/audit.ts').includes("language === 'en'"), '审计 PDF 语言参数未贯通');
      assert(src('src/main/preload.ts').includes("operatorName?: string, language?: 'zh' | 'en'") && src('src/renderer/pages/page-task-center.js').includes('window.getLang ? window.getLang()'), 'renderer 当前语言必须贯穿审计 PDF');
      for (const rel of ['src/renderer/pages/page-process-graph.js','src/renderer/pages/page-data-gateway.js','src/renderer/pages/page-task-data-editor.js','src/renderer/pages/page-backup.js']) {
        assert(!/showToast\([^\n]*(?:\.errorMsg|\.error_message)/.test(src(rel)), `${rel} 仍直接展示后端错误`);
      }
    });
    await t('S58-13 每任务唯一预测，历史偏置不回写、不校正，保留 v41 补偿审计索引', () => {
      // 迁移已按版本拆到 src/main/migrations/vNNN.ts：这里既查 v41 模块自己声明了 version: 41，
      // 也查 registry 真的把它装进了登记表——只查前者会漏掉"文件建了但没人跑"。
      // Q027：每任务仅有一条当前回执。历史 field_code 偏置只读，不能补证、修正预测或触发告警。
      const { biasCorrectionService:bias } = require(path.join(R,'dist/services/bias-correction-service'));
      const strict = require('node:assert/strict');
      const code = 'qa_s58_bias';
      db.exec('SAVEPOINT s58_bias');
      try {
        const task = taskRepo.createTask({ task_name:'S58-Q027', task_type:'current_optimization', task_source:'manual',
          confidentiality_level:'normal', creator_name:'S58', target_summary:'synthetic' });
        const put = db.prepare('INSERT INTO ml_prediction_results(task_id,prediction_json) VALUES (?,?)');
        put.run(task.id,'{}');
        strict.throws(()=>put.run(task.id,'{}'),/UNIQUE constraint failed: ml_prediction_results\.task_id/);
        db.prepare("INSERT INTO pred_bias_state(field_code,bias_value,n_samples,updated_at) VALUES (?,999,50,datetime('now'))").run(code);
        const before = bias.getBiasState().find(x=>x.field_code===code);
        strict.equal(before.bias_value,999);
        strict.equal(bias.recomputeAndStoreBias(task.id,JSON.stringify({[code]:1000})),null,'缺精确回执不能补造绑定');
        strict.deepEqual(bias.getBiasState().find(x=>x.field_code===code),before);
        strict.deepEqual(bias.applyCorrection([0,1.123456789].map(predicted_value=>({field_code:code,predicted_value}))),
          [0,1.123456789].map(v=>({field_code:code,raw_value:v,corrected_value:v,bias:0,n_samples:0})));
        strict.deepEqual(bias.checkGuards(),[]);
      } finally { db.exec('ROLLBACK TO s58_bias; RELEASE s58_bias'); }
      assert(src('src/main/migrations/v041.ts').includes('version: 41'), 'v41 补偿审计索引迁移模块缺失');
      assert(/^\s*v041,$/m.test(src('src/main/migrations/registry.ts')), 'v41 未装进迁移登记表');
      assertNotNull(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'").get(), '审计目标时间索引必须存在');
    });
  }

  // ══ SGX 业务可信度审查修复回归（2026-07-16 GX-1~14 + 交付文档 P2-4）═══════════
  section('SGX 业务可信度修复回归（P2-4 去 eval / GX-2 碳换算 / GX-3 覆盖降级 / GX-8 覆盖率 / GX-13 拦截沉淀）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalcGX = null, carbonGX = null, closedLoopGX = null, propGX = null;
    try { ({ economicCalcService: econCalcGX } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ carbonAccountingService: carbonGX } = require(path.join(R, 'dist/services/carbon-accounting-service'))); } catch (e) { /* skip */ }
    try { ({ closedLoopService: closedLoopGX } = require(path.join(R, 'dist/services/closed-loop-service'))); } catch (e) { /* skip */ }
    try { propGX = require(path.join(R, 'dist/services/prop-correlation-service')); } catch (e) { /* skip */ }

    // ── SGX-1 P2-4：prop compute_expr 自研算术解析器（去 eval）等价性 + 注入拒绝 ──
    if (!propGX || !propGX.evaluateComputeExpr) {
      skip('SGX-1 prop-correlation 未加载');
    } else {
      await t('SGX-1 evaluateComputeExpr：四则/优先级/括号/科学计数/一元号与算术等价，注入与畸形返回 null', () => {
        const ev = (e) => propGX.evaluateComputeExpr(e, {});
        // 合法表达式（替换后为纯数字算术）——与标准算术等价
        assert(Math.abs(ev('1+2*3') - 7) < 1e-9, '1+2*3=7');
        assert(Math.abs(ev('(1+2)*3') - 9) < 1e-9, '(1+2)*3=9');
        assert(Math.abs(ev('10/4') - 2.5) < 1e-9, '10/4=2.5');
        assert(Math.abs(ev('-(2+3)*2') - (-10)) < 1e-9, '一元负号 -(2+3)*2=-10');
        assert(Math.abs(ev('2.5e2 + 1') - 251) < 1e-9, '科学计数 2.5e2+1=251');
        assert(Math.abs(ev('1.2e-3*1000') - 1.2) < 1e-9, '负指数 1.2e-3*1000=1.2');
        // 除零 → 非有限 → null（不臆造）
        assertEq(ev('2/0'), null, '除零返回 null');
        // 注入 / 畸形 → null（解析器彻底拒绝，无动态执行面）
        assertEq(ev('alert(1)'), null, '函数调用被拒');
        assertEq(ev('1;2'), null, '语句分隔被拒');
        assertEq(ev('1+'), null, '不完整表达式被拒');
        assertEq(ev('2**3'), null, '幂运算符不在域内，拒绝而非静默求值');
      });
    }

    // ── SGX-6 GX-10：规则引擎表达式子评估异常 → fail-closed（determinate=false，不静默通过）──
    let ruleEngGX = null, exprSvcGX = null;
    try { ({ ruleEngineService: ruleEngGX } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    try { ({ expressionRuleService: exprSvcGX } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (e) { /* skip */ }
    if (!ruleEngGX || !exprSvcGX || !taskRepo) {
      skip('SGX-6 rule-engine/expression 依赖缺失');
    } else {
      await t('SGX-6 GX-10：表达式规则评估抛错 → checkMLOutput.determinate=false 且 loud 提示', () => {
        const tk = taskRepo.createTask({ task_name: 'SGX6规则', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx10' });
        const orig = exprSvcGX.checkExpressionRules;
        exprSvcGX.checkExpressionRules = () => { throw new Error('SGX10 强制表达式评估异常'); };
        try {
          const res = ruleEngGX.checkMLOutput(tk.id, { predictions: [{ field_code: 'sgx10_x', predicted_value: 1 }] });
          assertEq(res.determinate, false, 'GX-10：表达式约束整体评估异常必须置 determinate=false，不得静默通过');
          assert(String(res.summary).indexOf('表达式规则评估异常') >= 0, 'summary 应 loud 载明异常');
        } finally {
          exprSvcGX.checkExpressionRules = orig;
        }
      });
    }

    // ── 公用：建激活账套 + 条目 + 价格 + 字段绑定 + 任务（GX-2/3 共用模式）──
    if (!zdb || !econCalcGX || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 3; _i++) skip('SGX-2..5 依赖缺失');
    } else {
      const gxStamp = Date.now();

      // ── SGX-2 GX-3：calcWithOverrides 覆盖引入计价缺口时必须把 status 降级为 draft_incomplete ──
      await t('SGX-2 GX-3：complete 基线 + What-if 覆盖温度字段（非数量）→ newEcon.status=draft_incomplete', () => {
        const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0) ").run('SGX3账套_' + gxStamp).lastInsertRowid;
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_raw', 'raw', 'SGX3原料', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_prod', 'product', 'SGX3产品', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx3_extra', 'raw', 'SGX3温度绑定', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_raw', 3000, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_prod', 8000, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx3_extra', 100, 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_raw_qty', 'sgx3_raw', 'consume');
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_prod_qty', 'sgx3_prod', 'output');
        // 温度字段：单位 c → econMetricType 判为温度指标（非数量字段），基线无值故不计入
        zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgx3_temp_c', 'sgx3_extra', 'consume');
        graphRepo.upsertField({ field_code: 'sgx3_raw_qty', field_name: 'SGX3原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 'sgx3_prod_qty', field_name: 'SGX3产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 'sgx3_temp_c', field_name: 'SGX3反应温度', field_category: 'process', unit: 'c' });

        const tk = taskRepo.createTask({ task_name: 'SGX3核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx3' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 'sgx3_rm', 'SGX3原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 'sgx3_raw_qty', 'SGX3原料量', 2);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 'sgx3_prod_qty', 'SGX3产量', 1.5);

        const base = econCalcGX.calcForTask(tk.id, Number(book));
        assertEq(base.status, 'complete', '基线：原料+产品齐全、无缺口 → complete');
        const next = econCalcGX.calcWithOverrides(tk.id, { sgx3_temp_c: 300 }, Number(book));
        assertEq(next.status, 'draft_incomplete', 'GX-3：覆盖温度字段（非数量不能计价）→ status 必须降级为 draft_incomplete');
        assert(next.missing_inputs.some(m => String(m.code).indexOf('sgx3_temp_c') >= 0), 'missing_inputs 应含温度字段缺口');
      });

      // ── SGX-3 GX-8：marginalImpact 覆盖率 + 币种一致性 ──
      if (!recommendRepo) {
        skip('SGX-3 recommendRepo 缺失');
      } else {
        await t('SGX-3 GX-8：部分字段有系数 → coverage<1；混币 → deltaProfit=null', () => {
          const f1 = 'sgx8_f1_' + gxStamp, f2 = 'sgx8_f2_' + gxStamp;
          zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(f1, f1, 'process', 'pct');
          zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(f2, f2, 'process', 'pct');
          const tk = taskRepo.createTask({ task_name: 'SGX8覆盖率', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx8' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX8A', 'SGX8区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX8S', 'SGX8段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX8U', 'SGX8单元', 'reactor', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, f1, f1, 10);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, f2, f2, 20);
          // 仅 f1 配系数 → coverage=1/2
          zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(f1, 25);
          recommendRepo.saveRecommendations(tk.id, [{
            recommendation_code: 'SGX8-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
            goal_text: 'SGX8双字段', action_target_type: 'metric', action_target_code: f1, action_target_name: f1,
            action_direction: 'increase', suggested_range_min: 12, suggested_range_max: 14, unit: 'pct',
            priority_level: 'high', risk_level: 'low', model_reasoning_summary: 'gx8', confidence_level: 'high',
            physics_check_passed: 1, evidence_fields_json: JSON.stringify([{ field_code: f2, current_value: 20, suggested_value: 22 }])
          }]);
          const rec = recommendRepo.listRecommendationsByTask(tk.id).find(r => r.recommendation_code === 'SGX8-R1');
          const impact = econCalcGX.marginalImpact(rec.id);
          assertEq(impact.coverage, 0.5, 'GX-8：2 字段仅 1 个有系数 → coverage=0.5');
          assertEq(impact.currencyConsistent, true, '单一币种 → currencyConsistent=true');
          assert(impact.deltaProfit !== null, '有可量化字段 → deltaProfit 非空');

          // 混币：f2 也配系数但 USD → 拒算
          zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'USD')").run(f2, 10);
          const impact2 = econCalcGX.marginalImpact(rec.id);
          assertEq(impact2.currencyConsistent, false, 'GX-8：CNY/USD 混币 → currencyConsistent=false');
          assertEq(impact2.deltaProfit, null, 'GX-8：混币拒绝合并为单一收益 → deltaProfit=null');
        });
      }

      // ── SGX-4 GX-2 + GX-11：碳核算跨单位换算不抛 + partial 状态 ──
      if (!carbonGX || !carbonGX.carbonForTask || !carbonGX.upsertFactor) {
        skip('SGX-4 carbon 服务缺失');
      } else {
        await t('SGX-4 GX-2/11：能耗行 t × 碳因子 kg 换算成功不抛；kWh×kg 跨量纲→0计+partial', () => {
          const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX4账套_' + gxStamp).lastInsertRowid;
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgxc_gas', 'energy', 'SGX4燃气', 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgxc_elec', 'energy', 'SGX4电力', 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgxc_gas', 500, 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgxc_elec', 0.6, 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgxc_gas_t', 'sgxc_gas', 'consume');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run('sgxc_elec_kwh', 'sgxc_elec', 'consume');
          graphRepo.upsertField({ field_code: 'sgxc_gas_t', field_name: 'SGX4燃气量', field_category: 'process', unit: 't' });
          graphRepo.upsertField({ field_code: 'sgxc_elec_kwh', field_name: 'SGX4电耗', field_category: 'process', unit: 'kWh' });
          const tk = taskRepo.createTask({ task_name: 'SGX4碳核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx2' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX4A', 'SGX4区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX4S', 'SGX4段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX4U', 'SGX4单元', 'furnace', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'sgxc_gas_t', 'SGX4燃气量', 2);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'sgxc_elec_kwh', 'SGX4电耗', 100);
          carbonGX.upsertFactor({ energy_type: 'sgxc_gas', factor_kgco2_per_unit: 2.0, unit: 'kg' });
          carbonGX.upsertFactor({ energy_type: 'sgxc_elec', factor_kgco2_per_unit: 0.5, unit: 'kg' });

          const res = carbonGX.carbonForTask(tk.id, Number(book));  // GX-2：旧代码此处必抛 no such column: base_unit
          const gas = res.lines.find(l => l.field_code === 'sgxc_gas_t');
          assertNotNull(gas, '应有燃气碳排行');
          assert(Math.abs(gas.kgCo2 - 4000) < 1e-6, `GX-2：2t=2000kg×2.0=4000，实 ${gas.kgCo2}`);
          const elec = res.lines.find(l => l.field_code === 'sgxc_elec_kwh');
          assertNotNull(elec, '跨量纲行仍应出现');
          assertEq(elec.kgCo2, 0, 'kWh 与 kg 跨量纲不可换算 → 按 0 计');
          assertEq(res.status, 'partial', 'GX-11：存在按 0 计能耗行 → status=partial');
          assertEq(res.uncounted_lines, 1, 'GX-11：未计入行数=1');
          assert(Math.abs(res.totalKgCo2 - 4000) < 1e-6, '总碳排=可计入行合计');
        });
      }

      // ── SGX-5 GX-13：被规则拦截却被采纳的建议不得沉淀为 positive 经验，转告诫型 ──
      if (!closedLoopGX || !closedLoopGX.generateExperienceDrafts || !recommendRepo) {
        skip('SGX-5 closed-loop 依赖缺失');
      } else {
        await t('SGX-5 GX-13：block_reason 非空 + accepted → 生成 EXP-CAUTION（negative），不出 EXP-POS', () => {
          const tk = taskRepo.createTask({ task_name: 'SGX5闭环', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx13' });
          recommendRepo.saveRecommendations(tk.id, [{
            recommendation_code: 'SGX13-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
            goal_text: 'SGX13被拦截建议', action_target_type: 'metric', action_target_code: 'sgx13_f', action_target_name: 'SGX13字段',
            action_direction: 'increase', suggested_range_min: 1, suggested_range_max: 2, unit: 'pct',
            priority_level: 'high', risk_level: 'high', model_reasoning_summary: 'gx13', confidence_level: 'high',
            physics_check_passed: 0
          }]);
          const rec = recommendRepo.listRecommendationsByTask(tk.id).find(r => r.recommendation_code === 'SGX13-R1');
          // 标记为被硬规则拦截 + 专家仍采纳
          zdb.prepare("UPDATE recommendations SET block_reason=?, expert_decision_status='accepted', final_execution_value=1.5 WHERE id=?").run('第二道规则硬拦截：越安全上限', rec.id);
          const drafts = closedLoopGX.generateExperienceDrafts(tk.id);
          const caution = drafts.find(d => d.experience_code.indexOf('EXP-CAUTION-') === 0);
          assertNotNull(caution, 'GX-13：被拦截却采纳 → 应生成 EXP-CAUTION 告诫草稿');
          assertEq(caution.polarity, 'negative', '告诫草稿极性应为 negative');
          assert(caution.experience_body.indexOf('拦截历史') >= 0, '草稿正文应载明拦截历史');
          assert(!drafts.some(d => d.experience_code.indexOf('EXP-POS-') === 0), 'GX-13：不得再出现 EXP-POS 正向经验');
        });
      }

      // ── SGX-7 GX-4：放大经济评估——基准经济不完整（缺价）时不得输出正式 ROI/对照 ──
      // E2/T2-5：assessEcon 本身就是经济核算逻辑，T2-1 已在其内加 isEconomicsEnabled()
      // 前置拦截（关闭态 throw），本例测的正是其真实数值行为，移交 verify:econ。
      let scaleupGX = null;
      try { ({ scaleupService: scaleupGX } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
      if (!economicsOnline) {
        skip('SGX-7 经济模块已下线（见 verify:econ）');
      } else if (!scaleupGX || !scaleupGX.assessEcon) {
        skip('SGX-7 scaleup 服务缺失');
      } else {
        await t('SGX-7 GX-4：基准能耗条目缺价（draft）→ assessEcon.formal_status=draft_incomplete 且 roi/vsCurrentMargin=null', () => {
          const pc = 'SGX4_PC_' + gxStamp;
          const prodField = 'sgx4_prod_' + gxStamp;
          const energyField = 'sgx4_energy_' + gxStamp;
          const prodItem = 'sgx4_proditem_' + gxStamp;
          const energyItem = 'sgx4_energyitem_' + gxStamp;
          const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX7账套_' + gxStamp).lastInsertRowid;
          zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc, 'SGX7工艺');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(prodItem, 'product', 'SGX7产品', 't');
          zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(energyItem, 'energy', 'SGX7能耗', 'kWh');
          zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, prodItem, 50, 't');
          // 故意不给能耗条目配价格 → calcForTask 产生 price 缺口 → draft_incomplete
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(prodField, prodItem, 'output');
          zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(energyField, energyItem, 'consume');

          const tk = taskRepo.createTask({ task_name: 'SGX7基准', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx4' });
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(pc, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SGX7A', 'SGX7区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SGX7S', 'SGX7段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SGX7U', 'SGX7单元', 'unit', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, energyField, 'SGX7能耗', 100, 'kWh');
          zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField, 'SGX7产量', 10, 't');

          const project = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES (?)").run('SGX7放大项目').lastInsertRowid;
          const insLevel = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
          insLevel.run(project, 'lab', pc, JSON.stringify({ volume_m3: 1 }));
          insLevel.run(project, 'prod', pc, JSON.stringify({ volume_m3: 10 }));
          const predict = JSON.stringify({ [prodField]: { mean: 15, ci_low: 14, ci_high: 16 } });
          const runId = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)').run(project, 'lab', 'prod', 10, predict, 0).lastInsertRowid;

          const res = scaleupGX.assessEcon({ run_id: Number(runId), book_id: Number(book), investment_cny: 1000, annual_factor: 10 });
          assertEq(res.formal_status, 'draft_incomplete', 'GX-4：基准缺能耗价 → calc 草稿 → formal_status=draft_incomplete');
          assertEq(res.roi, null, 'GX-4：草稿口径不得输出 ROI');
          assertEq(res.vsCurrentMargin, null, 'GX-4：草稿口径不得输出现产对照差额');
          assert(res.warnings.some(w => String(w).indexOf('草稿估算') >= 0 || String(w).indexOf('输入不完整') >= 0), 'GX-4：应载明草稿/不完整警示');
        });
      }

      // ── SGX-8 GX-12：历史绑定（pricing_eligibility=blocked）跨单位自动计价时 loud 点名 + 可列出 ──
      await t('SGX-8 GX-12：legacy 绑定跨单位折算计价 → warnings 点名 + listLegacyFieldLinks 列出', () => {
        const book = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 0)").run('SGX8L账套_' + gxStamp).lastInsertRowid;
        zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run('sgx12_raw', 'raw', 'SGX12原料', 't');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book, 'sgx12_raw', 1000, 't');
        // 历史直写绑定：显式 pricing_eligibility='blocked'（非 direct/approved_conversion）→ legacy
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role, pricing_eligibility) VALUES (?,?,?,'blocked')").run('sgx12_raw_kg', 'sgx12_raw', 'consume');
        graphRepo.upsertField({ field_code: 'sgx12_raw_kg', field_name: 'SGX12原料量', field_category: 'raw_material', unit: 'kg' });
        const tk = taskRepo.createTask({ task_name: 'SGX12legacy', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX', target_summary: 'gx12' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 'sgx12_rm', 'SGX12原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 'sgx12_raw_kg', 'SGX12原料量', 500);
        const res = econCalcGX.calcForTask(tk.id, Number(book));
        const line = res.raw_lines.find(l => l.field_code === 'sgx12_raw_kg');
        assertNotNull(line, '历史绑定行仍参与核算');
        assert(Math.abs(line.cost - 500) < 1e-6, '500kg=0.5t×1000=500（跨单位自动折算）');
        assert(res.warnings.some(w => String(w).indexOf('历史绑定') >= 0), 'GX-12：应 loud 点名历史绑定跨单位自动计价');
        const legacy = econCalcGX.listLegacyFieldLinks();
        assert(legacy.some(x => x.field_code === 'sgx12_raw_kg' && x.pricing_eligibility === 'blocked'), 'GX-12：listLegacyFieldLinks 应列出该 blocked 绑定供复核');
      });
    }
  }

  // ══ SHB 历史库回填：写库失败不得伪装成「历史库无数据」（静态断言）════════════
  // 背景：原实现 `catch (e) { missed++ }` 把写库失败与「该时刻无数据」合并计数，
  // 用户看到「已回填 X 个（Y 个无对应时刻数据）」时，Y 里可能混着写入失败。
  section('SHB 历史库回填失败区分');
  {
    const hbSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
    const hbFn = (hbSrc.match(/window\.doHistorianBackfill\s*=\s*async function[\s\S]*?\n};/) || [])[0];

    await t('SHB-1 能定位 doHistorianBackfill 函数体', () => {
      assertNotNull(hbFn, '应能定位 doHistorianBackfill 函数体');
    });

    // V6.8 RV2 补：回填改由服务端单事务完成（整单成功或整单回滚），不再逐格写。
    // 守的能力不变——「写库失败不得伪装成历史库无数据」——只是判据换到新结构上。
    const svcSrc = fs.readFileSync(path.join(R, 'src/services/task-historian-backfill-service.ts'), 'utf8');

    await t('SHB-2 回填走服务端单事务接口，渲染层不再逐格调用手工改值接口', () => {
      assert(/window\.api\.process\.backfillFromHistorian\(/.test(hbFn), '应调用服务端回填接口');
      assert(!/updateMetricValue\(/.test(hbFn), '回填不得再逐格走手工改值接口（会把历史库来源记成手工录入）');
      assert(/db\.transaction\(/.test(svcSrc), '服务端回填必须在单个事务内完成');
    });

    // Q099：明确失败可重试；抛错可能发生在写入后，必须标为未核实并阻止继续交审。
    async function backfill(reply) {
      const elements = {editorScrollContainer:{dataset:{}},histBackfillT0:{value:'2026-01-02T03:04'},histBackfillInterval:{value:'120'}};
      let calls=0, refresh=0;
      const ui = require('../helpers/renderer-vm').loadRenderer(['src/renderer/pages/page-task-data-editor.js'],{
        currentEditTaskId:31,currentPage:'page-task-data-editor',currentUserInfo:{id:7},
        document:{addEventListener(){},getElementById:id=>elements[id] || null},
        window:{GwFeatureModules:{taskDataEditorState:{get:()=>null}},
          api:{process:{backfillFromHistorian:async()=>{ calls++; return reply(); }}}},
      });
      ui.context.renderTaskDataEditor=()=>{ refresh++; return true; };
      ui.call('showHistorianBackfillModal');
      assertEq(await ui.call('doHistorianBackfill'),false,'失败或未写入不能当作成功');
      assert(calls===1 && refresh===0 && ui.toasts.length===1,'必须调用一次且只提示一次，不得转入成功刷新');
      return {...ui.toasts[0],allowed:ui.call('taskEditorAllowsAnalysis',31)};
    }

    await t('SHB-3 明确失败报错，抛错标为未核实并阻止交审，不得伪装成无数据', async () => {
      const failed = await backfill(()=>({ok:false,error:'合成失败'}));
      assert(failed.type==='error' && failed.message==='合成失败','ok:false 必须明确报错');
      const unknown = await backfill(()=>{ throw new Error('断开'); });
      assert(unknown.type==='warning' && unknown.message.includes('未核实') && !unknown.allowed,'抛错必须阻止交审');
    });

    await t('SHB-4 只有成功且完整的回执才可区分无匹配和无需回填', async () => {
      const empty = {filled:0,filled_codes:[],no_data:0,no_data_codes:[],lineage_recorded:0,unlinked_cells:0};
      const missing = await backfill(()=>({ok:true,data:{...empty,no_data:1,no_data_codes:['QA_TEMP']}}));
      assert(missing.type==='info' && missing.message.includes('1 行无匹配') && missing.allowed,'明确无匹配时才提示无匹配');
      const full = await backfill(()=>({ok:true,data:empty}));
      assert(full.type==='info' && full.message.includes('没有需要回填') && full.allowed,'无需填写不等于无匹配');
      const malformed = await backfill(()=>({ok:true,data:{...empty,no_data:1}}));
      assert(malformed.type==='warning' && malformed.message.includes('未核实') && !malformed.allowed,'计数与清单不符不得报无匹配');
    });

    await t('SHB-5 服务端对整字段无命中的行计入 no_data（不漏计）', () => {
      // V6.8 Z1 ㉕：只补空格后，「已有值无需补」的行也会 cells 为空——这类行不算没数据；
      // 仍须保证「整行无任何命中」计入 no_data（功能口径另由 v68-b2-lab-historian-lineage 动态断言）。
      assert(/if \(cells\.length === 0\) \{[\s\S]{0,300}?if \(!anyHit\) \{\s*result\.no_data \+= 1;/.test(svcSrc), '无任何命中的行应计入 no_data');
    });

    await t('SHB-6 回填成功提示同步 en.js（i18n 规则 #9）', () => {
      const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
      assert(en.indexOf('已回填 {n} 个字段的时序数据（{m} 个字段历史库无对应时刻数据）') >= 0, '成功文案应有英文');
    });
  }

  // ══ SGX6 GX-6 ML 输入完整率（低覆盖 predict 透出 input_coverage / What-if 低覆盖告警 / 满覆盖对照不告警）══
  // 待测试追踪表登记项，需 ml_server 在线；离线自动 skip（不 fail）。
  section('SGX6 GX-6 ML 输入完整率（predict input_coverage / whatif 低覆盖告警 / 满覆盖不告警对照）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let whatIfGX6 = null;
    try { ({ whatIfService: whatIfGX6 } = require(path.join(R, 'dist/services/whatif-service'))); } catch (e) { /* skip */ }
    const mlOnlineGX6 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!mlBridge || !whatIfGX6 || !taskRepo || !graphRepo || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('SGX6 依赖缺失');
    } else if (!mlOnlineGX6) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 SGX6 端到端');
    } else {
      const stampGX6 = Date.now();
      const PC = 'SGX6_' + stampGX6;
      const sleepGX6 = ms => new Promise(r => setTimeout(r, ms));
      const waitTrainedGX6 = async (pc, timeoutMs = 60000) => {
        const t0 = Date.now(); let st = null;
        while (Date.now() - t0 < timeoutMs) {
          st = await mlBridge.getTrainStatus(pc);
          if (st && st.status !== 'training' && st.model_loaded) return st;
          if (st && st.status === 'failed') return st;
          await sleepGX6(1000);
        }
        return st;
      };

      // 5 特征 schema：训练时全部齐全，predict 时刻意只喂 1 个 → 覆盖率 1/5=0.2 < 0.8
      const FEATS = ['sgx6_f1', 'sgx6_f2', 'sgx6_f3', 'sgx6_f4', 'sgx6_f5'];
      const TARGET = 'sgx6_y';
      await mlBridge.clearMLData(PC).catch(() => {});
      await mlBridge.setSchema(FEATS, [TARGET], undefined, undefined, undefined, undefined, PC);
      const samplesGX6 = [];
      for (let i = 0; i < 60; i++) {
        samplesGX6.push({
          sgx6_f1: i % 20, sgx6_f2: (i * 2) % 15, sgx6_f3: (i * 3) % 10,
          sgx6_f4: (i * 5) % 8, sgx6_f5: (i * 7) % 6,
          sgx6_y: 2 * (i % 20) + (i * 2) % 15,
        });
      }
      await mlBridge.trainFromSamples(samplesGX6, PC);
      const trainSt = await waitTrainedGX6(PC);
      if (!trainSt || !trainSt.model_loaded) {
        for (let _i = 0; _i < 4; _i++) skip('SGX6 训练未完成，跳过');
      } else {
        // 六层包最小骨架：仅 layer3_process_dynamic 携带工艺参数（predict 契约=原始六层包）
        const mkCtx = (metrics) => ({
          layer3_process_dynamic: [{
            stages: [{
              units: [{
                metrics,
              }],
            }],
          }],
        });

        let taskLowId = null, taskFullId = null;

        await t('SGX6-1 低覆盖 predict：H5 KEY_FEATURES_MISSING 拒答，异常仍披露 input_coverage=1/5', async () => {
          const tk = taskRepo.createTask({ task_name: 'SGX6_LOW', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'low coverage' });
          taskLowId = tk.id;
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          const ctx = mkCtx([{ field_code: 'sgx6_f1', actual_value: 5, current_value: 5 }]);
          let err = null;
          try { await mlBridge.predict({ task_id: tk.id, context_json: ctx }); }
          catch (e) { err = e; }
          assert(err && err.code === 'ML_UQ_ABSTAIN', `低覆盖必须 H5 拒答，实际=${err && err.code}`);
          assert(err.reasonCodes.includes('KEY_FEATURES_MISSING'), `拒答原因应含 KEY_FEATURES_MISSING，实际=${JSON.stringify(err.reasonCodes)}`);
          assertNotNull(err.inputCoverage, 'ABSTAIN 异常仍应披露 input_coverage');
          assertEq(err.inputCoverage.total, 5, '异常 coverage total=特征数 5');
          assertEq(err.inputCoverage.covered, 1, '异常 coverage covered=1');
          assertEq(err.inputCoverage.coverage, 0.2, '异常 coverage=1/5=0.2');
          assert(Array.isArray(err.inputCoverage.filled_cols) && err.inputCoverage.filled_cols.length === 4, `filled_cols 应含 4 个被中位数填充的特征，实际 ${err.inputCoverage.filled_cols && err.inputCoverage.filled_cols.length}`);
        });

        await t('SGX6-2 满覆盖 predict 对照：5/5 全给齐 → coverage=1（不触发低覆盖路径）', async () => {
          const tk = taskRepo.createTask({ task_name: 'SGX6_FULL', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'full coverage' });
          taskFullId = tk.id;
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          // 取训练集中 i=10 的真实联合样本，避免旧 fixture 把 f4/f5 喂到训练域外。
          const inDomain = [10, 5, 0, 2, 4];
          const ctx = mkCtx(FEATS.map((fc, i) => ({ field_code: fc, actual_value: inDomain[i], current_value: inDomain[i] })));
          const out = await mlBridge.predict({ task_id: tk.id, context_json: ctx });
          assertEq(out.input_coverage.covered, 5, '满覆盖 covered=5');
          assertEq(out.input_coverage.coverage, 1, '满覆盖 coverage=1');
        });

        // ── What-if 侧：whatif-service 消费 predictEphemeral 的 input_coverage，覆盖率<0.8 时追加告警 ──
        // 任务需在 task_process_metric_values 中记录工艺指标，taskContextBuilder.build() 才能据此
        // 拼出 layer3 六层包；覆盖不足体现为「任务只记录了部分 SGX6 特征」。
        function mkWhatIfTask(name, fcList) {
          const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SGX6', target_summary: 'whatif coverage' });
          zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'GX6A', 'SGX6装置区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'GX6S', 'SGX6工段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'GX6U', 'SGX6单元', 'reactor', 0);
          for (const fc of fcList) {
            graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', process_code: PC });
            zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, fc, 4);
          }
          return tk.id;
        }

        await t('SGX6-3 What-if 低覆盖（任务仅记录 1/5 特征）→ warnings 含「仅 N/M 特征来自真实数据」', async () => {
          const tid = mkWhatIfTask('SGX6_WHATIF_LOW', ['sgx6_f1']);
          const res = await whatIfGX6.run({ taskId: tid, overrides: { sgx6_f1: 9 } });
          assert(res.warnings.some(w => /H5 自适应不确定性拒答：KEY_FEATURES_MISSING/.test(w)), `warnings 应保留 H5 拒答原因，实际=${JSON.stringify(res.warnings)}`);
          assert(res.warnings.some(w => /仅 \d+\/\d+ 个特征来自真实数据/.test(w)), `warnings 应含低覆盖提示，实际=${JSON.stringify(res.warnings)}`);
          assert(res.warnings.some(w => /仅 1\/5 个特征来自真实数据/.test(w)), `低覆盖文案应报 1/5，实际=${JSON.stringify(res.warnings)}`);
        });

        await t('SGX6-4 对照：What-if 满覆盖（任务记录全部 5 特征）→ 不应出现低覆盖 warning', async () => {
          const tid = mkWhatIfTask('SGX6_WHATIF_FULL', FEATS);
          const res = await whatIfGX6.run({ taskId: tid, overrides: { sgx6_f1: 9 } });
          assert(!res.warnings.some(w => /个特征来自真实数据/.test(w)), `满覆盖不应出现低覆盖提示，实际=${JSON.stringify(res.warnings)}`);
        });
      }

      await mlBridge.clearMLData(PC).catch(() => {});
    }
  }

}

module.exports = { run: runSecurityCredibilityRegression };
