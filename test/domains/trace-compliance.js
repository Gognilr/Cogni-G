'use strict';

/** S89 任务中心重调/选模型、S90 出境合规、S91 映射模板与 S93 批次谱系领域测试。 */
async function run(ctx) {
    const { R, path, fs, db, dbMod, taskRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S89 任务中心重试按 R7 重新选择路由并由首个云请求确认');
  {
    const ptc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
    // 截取 retryCallModelDirect 函数体（到下一个 window. 顶层声明为止）
    const m = ptc.match(/window\.retryCallModelDirect\s*=\s*async function[\s\S]*?\n};/);

    await t('S89-1 retryCallModelDirect 函数存在', () => {
      assertNotNull(m, '应能定位 retryCallModelDirect 函数体');
    });

    await t('S89-2 直接重调先进入模型与外发方式选择', () => {
      const body = m ? m[0] : '';
      assert(/chooseOutboundMethod\(\s*taskId\s*\)/.test(body),
        '重试应重新进入模型与路由选择，不能预先批准具体正文');
    });

    await t('S89-3 直接重调不再自己直调 callModel（避免跳过路由选择）', () => {
      const body = m ? m[0] : '';
      assert(!/callModel\(/.test(body), 'retryCallModelDirect 不应再直接 callModel(');
    });

    await t('S89-4 选择和提交保留操作意图，任务外发授权由主进程确认后登记', () => {
      assert(/window\.confirmOutboundAndSend\s*=\s*window\.chooseOutboundMethod/.test(ptc),
        '兼容入口只委托到模型与路由选择');
      const selection = ptc.match(/window\.chooseOutboundMethod\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(selection, '应能定位模型与路由选择函数');
      assert(!/outbound_permission/.test(selection ? selection[0] : ''),
        '选择模型与路由时不能预先记录外发授权');
      const submit = ptc.match(/window\.executeSubmitTask\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(submit, '应能定位用户确认继续分析后的提交函数');
      const body = submit ? submit[0] : '';
      assert(!/outbound_permission/.test(body) && /callModel\(taskId, selectedProviderIds\)/.test(body)
        && /api\.cdp\.export\(taskId,/.test(body), '提交应进入受控直连或离线导出入口');
      const direct = fs.readFileSync(path.join(R, 'src/services/external-model-call-service.ts'), 'utf8');
      const guarded = direct.slice(direct.indexOf('async function executeGuardedOutboundAttempt'), direct.indexOf('export interface ModelCallConfig'));
      assert(guarded.indexOf('if (!matchesOutboundRequestApproval(') > 0 &&
        guarded.indexOf('recordReviewedOutboundPermission(') > guarded.indexOf('if (!matchesOutboundRequestApproval('),
      '主进程必须在正文哈希确认后登记首次授权');
    });
  }

  // ══ S90 V5.0 数据出境合规报告 ═══════════════════════════════════════════
  section('S90 V5.0 数据出境合规报告（统计聚合 / 空周期 / 金丝雀降级）');
  {
    let complianceSvc;
    try { ({ complianceReportService: complianceSvc } = require(path.join(R, 'dist/services/compliance-report-service'))); } catch (e) {}
    if (!complianceSvc || !db) {
      for (let _i = 0; _i < 3; _i++) skip('S90 依赖缺失');
    } else {
      const from90 = '2098-07-01T00:00:00';
      const to90 = '2098-07-31T23:59:59';
      db.prepare(`INSERT INTO outbound_security_audits
        (task_id, approval_uuid, status, target_provider_id, target_provider_type, desensitization_required, desensitization_applied,
         field_a_count, field_b_count, field_c_blocked_count, payload_hash, system_sign, created_at)
        VALUES (1, ?, 'sent', 's90_cloud', 'cloud', 1, 1, 1, 2, 3, 'h1', 'sig1', '2098-07-05T10:00:00')`).run('s90a');
      db.prepare(`INSERT INTO outbound_security_audits
        (task_id, approval_uuid, status, target_provider_id, target_provider_type, desensitization_required, desensitization_applied,
         field_a_count, field_b_count, field_c_blocked_count, payload_hash, system_sign, created_at)
        VALUES (1, ?, 'sent', 's90_local', 'local', 1, 0, 0, 1, 2, 'h2', 'sig2', '2098-07-06T10:00:00')`).run('s90b');
      db.prepare(`INSERT INTO restore_audit_logs (task_id, field_code, restore_mode, operator_name, restored_at)
        VALUES (1, 's90_field', 'restore', 'S90', '2098-07-07T10:00:00')`).run();
      // QW1：审计行必须在链上——直接裸 INSERT（缺 prev_hash/entry_hash）会在主库链中留洞，
      // 后续 verifyChain（SQW1 段）报断裂，且 writeAuditLog 见 NULL entry_hash 会从创世锚重新分叉。
      // 按合法链写法手工封链（created_at 保留 2098 以命中本段合规窗口）。
      {
        const s90cat = '2098-07-08T10:00:00';
        const s90prev = db.prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY id DESC LIMIT 1').get();
        const s90prevHash = s90prev ? s90prev.entry_hash : dbMod.AUDIT_CHAIN_GENESIS;
        const s90ins = db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash)
          VALUES ('HISTORIAN_IMPORT', 'historian_batch', 1, NULL, 'S90', '{}', ?, ?)`).run(s90cat, s90prevHash);
        const s90id = Number(s90ins.lastInsertRowid);
        const s90hash = dbMod.computeAuditEntryHash(s90prevHash, s90id, 'HISTORIAN_IMPORT', 'historian_batch', 1, null, 'S90', '{}', s90cat);
        db.prepare('UPDATE audit_logs SET entry_hash = ? WHERE id = ?').run(s90hash, s90id);
      }

      await t('S90-1 stats 聚合外发/脱敏/C 类/恢复/高危操作', () => {
        const s = complianceSvc.stats(from90, to90);
        assertEq(s.outbound.total, 2, '外发次数');
        assertEq(s.outbound.desensApplied, 1, '脱敏执行次数');
        assertEq(s.outbound.cBlockedFields, 5, 'C 类拦截');
        assertEq(s.restore.operations, 1, '恢复操作');
        assert(s.highRiskOps.total >= 1, '高危操作应计数');
      });
      await t('S90-2 空周期返回 0 不崩', () => {
        const s = complianceSvc.stats('2099-01-01T00:00:00', '2099-01-02T00:00:00');
        assertEq(s.outbound.total, 0);
        assertEq(s.outbound.desensRate, 0);
      });
      await t('S90-3 金丝雀无检出落库时 detections=null', () => {
        const s = complianceSvc.stats(from90, to90);
        assertEq(s.canary.detections, null, '无检出表不得臆造 0');
        assert(complianceSvc.buildReportHtml(s, 'zh').includes('数据出境合规报告'), 'HTML 应生成');
      });
    }
  }

  // ══ S91 V5.0 historian 映射模板 ═════════════════════════════════════════
  section('S91 V5.0 导入映射模板记忆（签名 / 命中 / 停用）');
  {
    let histSvc91;
    try { ({ historianImportService: histSvc91 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) {}
    if (!histSvc91 || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S91 依赖缺失');
    } else {
      const headersA = ['Time', 'TIC-101', 'PIC-202'];
      const headersB = ['PIC-202', 'Time', 'TIC-101'];
      let tpl91;
      await t('S91-1 header_sig 对列序稳定', () => {
        assertEq(histSvc91.computeHeaderSig(headersA), histSvc91.computeHeaderSig(headersB), '排序后签名应一致');
      });
      await t('S91-2 save + match 命中模板', () => {
        const sig = histSvc91.computeHeaderSig(headersA);
        tpl91 = histSvc91.saveMappingTemplate({
          template_name: 'S91模板',
          header_sig: sig,
          mapping: [{ source_header: 'TIC-101', field_code: 's91_temp' }],
          process_code: 'S91_PC'
        });
        const hit = histSvc91.findTemplateBySig(sig, 'S91_PC');
        assertNotNull(hit, '应命中模板');
        assertEq(hit.template_id, tpl91.template_id);
      });
      await t('S91-3 不同表头不误命中', () => {
        const sig = histSvc91.computeHeaderSig(['Time', 'NEW-COL']);
        assertEq(histSvc91.findTemplateBySig(sig, 'S91_PC'), null);
      });
      await t('S91-4 停用后不再命中', () => {
        histSvc91.disableMappingTemplate(tpl91.template_id);
        assertEq(histSvc91.findTemplateBySig(tpl91.header_sig, 'S91_PC'), null);
      });
    }
  }

  section('S93 V5.0 批次谱系追溯（自动建边 / 递归上下游 / 环保护）');
  {
    let traceSvc93;
    try { ({ batchTraceService: traceSvc93 } = require(path.join(R, 'dist/services/batch-trace-service'))); } catch (e) {}
    if (!traceSvc93 || !taskRepo || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S93 依赖缺失');
    } else {
      const tkA = taskRepo.createTask({ task_name:'S93批次A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S93', target_summary:'trace' });
      const tkB = taskRepo.createTask({ task_name:'S93批次B', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S93', target_summary:'trace' });
      db.prepare("UPDATE analysis_tasks SET linked_batch_code='S93_PROD_A' WHERE id=?").run(tkA.id);
      db.prepare("UPDATE analysis_tasks SET linked_batch_code='S93_PROD_B' WHERE id=?").run(tkB.id);
      db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM', 'S93原料', 'S93_MAT_1', 1)").run(tkA.id);
      db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name, material_batch_code, is_replaceable) VALUES (?, 'RM', 'S93原料', 'S93_MAT_1', 1)").run(tkB.id);
      await t('S93-1 seedFromTask 自动建 material→production 边', () => {
        const r = traceSvc93.seedFromTask(tkA.id);
        assertEq(r.inserted, 1, '首次应新增一条');
        const again = traceSvc93.seedFromTask(tkA.id);
        assertEq(again.inserted, 0, '重复建边应被 UNIQUE 吸收');
      });
      await t('S93-2 seedFromAllTasks 补齐同原料多生产批次', () => {
        traceSvc93.seedFromAllTasks();
        const impact = traceSvc93.impactSet('material', 'S93_MAT_1');
        assert(impact.some(x => x.code === 'S93_PROD_A'), '应含 A 批');
        assert(impact.some(x => x.code === 'S93_PROD_B'), '应含 B 批');
      });
      await t('S93-3 traceDown / traceUp 双向可达', () => {
        traceSvc93.addEdge({ parent_kind:'production', parent_code:'S93_PROD_A', child_kind:'product', child_code:'S93_PRODUCT_X' });
        const down = traceSvc93.traceDown('material', 'S93_MAT_1');
        assert(JSON.stringify(down).includes('S93_PRODUCT_X'), '向下应到产品批');
        const up = traceSvc93.traceUp('product', 'S93_PRODUCT_X');
        assert(JSON.stringify(up).includes('S93_MAT_1'), '向上应回原料批');
      });
      await t('S93-4 环保护不死循环', () => {
        traceSvc93.addEdge({ parent_kind:'product', parent_code:'S93_PRODUCT_X', child_kind:'material', child_code:'S93_MAT_1' });
        const down = traceSvc93.traceDown('material', 'S93_MAT_1');
        assert(JSON.stringify(down).length < 20000, '环保护应截断');
      });
    }
  }


}

module.exports = { run };
