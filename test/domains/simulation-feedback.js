'use strict';

/**
 * V6.3 Q1：推演溯源、基准任务、实测回录与命中率领域（SMT1/SMT1-UI/SMT2/SMT2-UI）。
 */
async function runSimulationFeedback({
  R, path, fs, dbMod, taskRepo, mlBridge,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SMT1 V5.3 T1 推演溯源与基准任务可选 (T1)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT1 = null;
    try { ({ scaleupService: scaleSvcT1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT1 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('SMT1 依赖缺失');
    } else {
      const stampT1 = Date.now();
      const pcT1 = 'SMT1_PC_' + stampT1;
      const pcOther = 'SMT1_OTHER_' + stampT1;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcT1, 'SMT1工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcOther, 'SMT1其它工艺');
      const createdTaskIds = [];
      const createdProjectIds = [];
      const mkTaskT1 = (name, pc, createdAt) => {
        const r = zdb.prepare(
          "INSERT INTO analysis_tasks (task_code, task_name, task_type, task_source, confidentiality_level, target_summary, creator_name, task_status, process_code, created_at, updated_at, analysis_completed_at) VALUES (?,?,?,?,?,?,?,'result_generated',?,?,?,?)"
        ).run('SMT1-' + name + '-' + stampT1, name, 'current_optimization', 'manual', 'normal', 'smt1', 'SMT1', pc, createdAt, createdAt, createdAt);
        const id = Number(r.lastInsertRowid);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(id, 'smt1_' + name, name, 1);
        createdTaskIds.push(id);
        return id;
      };
      const cleanupT1 = () => {
        for (const id of createdTaskIds) { try { zdb.prepare('DELETE FROM task_product_result_values WHERE task_id=?').run(id); } catch (_) {} try { zdb.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
        for (const pid of createdProjectIds) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(pid); } catch (_) {}
        }
        try { zdb.prepare('DELETE FROM process_defs WHERE process_code IN (?,?)').run(pcT1, pcOther); } catch (_) {}
      };

      await t('SMT1-1 迁移：scaleup_runs 六个溯源/回录列存在', () => {
        const cols = zdb.prepare('PRAGMA table_info(scaleup_runs)').all().map(c => c.name);
        for (const col of ['basis_task_id', 'model_version', 'ci_k_used', 'extrapolation_limit_used', 'actual_json', 'verified_at']) {
          assert(cols.includes(col), `scaleup_runs 应含列 ${col}`);
        }
      });

      await t('SMT1-2 listBasisTasks：绑定工艺最近任务按时间倒序、字段齐；未绑定工艺抛错', () => {
        const proj = scaleSvcT1.createProject({ name: 'SMT1 项目 ' + stampT1 });
        createdProjectIds.push(proj.id);
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: pcT1, scale_basis: { volume_m3: 1 } });
        const idOld = mkTaskT1('old', pcT1, '2020-01-01 00:00:00');
        const idNew = mkTaskT1('new', pcT1, '2030-01-01 00:00:00');
        const list = scaleSvcT1.listBasisTasks(proj.id, 'lab');
        assertArr(list, 2, 'listBasisTasks 应至少返回 2 个任务');
        assertEq(list[0].id, idNew, '首个应为最新任务（created_at DESC）');
        assert(list.some(x => x.id === idOld), '列表应含较早任务');
        assert('task_code' in list[0] && 'task_name' in list[0] && 'created_at' in list[0], '返回字段应齐');
        let threw = false;
        try { scaleSvcT1.listBasisTasks(proj.id, 'prod'); } catch (_) { threw = true; }
        assert(threw, '未绑定工艺应抛错');
      });

      await t('SMT1-3 runScaleup：基准任务工艺不符 → ok:false 且报工艺不一致（ML 调用前离线可测）', async () => {
        const proj = scaleSvcT1.createProject({ name: 'SMT1 mismatch ' + stampT1 });
        createdProjectIds.push(proj.id);
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: pcT1, scale_basis: { volume_m3: 1 } });
        scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'prod', process_code: pcT1, scale_basis: { volume_m3: 10 } });
        const otherTask = mkTaskT1('other', pcOther, '2025-01-01 00:00:00');
        const res = await scaleSvcT1.runScaleup(proj.id, 'lab', 'prod', {}, otherTask);
        assertEq(res.ok, false, '工艺不符的基准任务应阻断');
        assert(/不一致|工艺/.test(res.error || ''), `错误信息应含工艺不匹配语义，实际：${res.error}`);
      });

      const mlOnlineT1 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
      if (!mlBridge || !mlOnlineT1) {
        skip('ml_server 离线，跳过 SMT1-4 全链落库');
      } else {
        await t('SMT1-4 runScaleup：指定基准任务全链落库 basis_task_id/ci_k_used/extrapolation_limit_used', async () => {
          const sleepT1 = ms => new Promise(r => setTimeout(r, ms));
          const PC = pcT1;
          await mlBridge.clearMLData(PC).catch(() => {});
          await mlBridge.setSchema(['smt1_x1', 'smt1_x2'], ['smt1_y'], undefined, undefined, undefined, undefined, PC);
          const samples = [];
          // 与 S81 相同，指定基准任务的 (6,2) 必须由足量联合域样本和有效 OOF
          // 残差支撑；不能靠放宽 H5 或把拒答伪装为落库预测来通过全链断言。
          for (let i = 0; i < 120; i++) {
            const x1 = i % 10;
            const x2 = Math.floor(i / 10) % 8;
            samples.push({ smt1_x1: x1, smt1_x2: x2, smt1_y: 2 * x1 + x2 + ((i % 7) - 3) * 0.03 });
          }
          await mlBridge.trainFromSamples(samples, PC);
          { const t0 = Date.now(); while (Date.now() - t0 < 60000) { const st = await mlBridge.getTrainStatus(PC); if (st && st.status !== 'training' && st.model_loaded) break; await sleepT1(1000); } }
          const tk = taskRepo.createTask({ task_name: 'SMT1链路', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMT1', target_summary: 'chain' });
          createdTaskIds.push(tk.id);
          // P3 基准任务只允许已完成模型分析且有有效数值的任务；这里构造满足该门槛的真实基准，
          // 不能为在线全链测试而放宽生产服务对 draft 的阻断。
          zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='result_generated', analysis_completed_at=datetime('now') WHERE id=?").run(PC, tk.id);
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'SMT1A', 'SMT1区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'SMT1S', 'SMT1段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'SMT1U', 'SMT1元', 'reactor', 0);
          const insMv = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)');
          insMv.run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'smt1_x1', 'SMT1特征1', 5);
          insMv.run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 'smt1_x2', 'SMT1特征2', 2);
          const proj = scaleSvcT1.createProject({ name: 'SMT1 chain ' + stampT1 });
          createdProjectIds.push(proj.id);
          scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'lab', process_code: PC, scale_basis: { volume_m3: 1 } });
          scaleSvcT1.upsertLevel({ project_id: proj.id, level: 'pilot', process_code: PC, scale_basis: { volume_m3: 5 } });
          const res = await scaleSvcT1.runScaleup(proj.id, 'lab', 'pilot', { smt1_x1: 6 }, tk.id);
          assert(res.ok, `推演应成功：${res.error || ''}`);
          const row = zdb.prepare('SELECT basis_task_id, model_version, ci_k_used, extrapolation_limit_used FROM scaleup_runs WHERE id=?').get(res.run_id);
          assertNotNull(row, '推演记录应落库');
          assertEq(row.basis_task_id, tk.id, 'basis_task_id 应落所用基准任务');
          assert(row.ci_k_used != null, 'ci_k_used 应写入');
          assert(row.extrapolation_limit_used != null, 'extrapolation_limit_used 应写入');
          await mlBridge.clearMLData(PC).catch(() => {});
        });
      }

      cleanupT1();
    }
  }

  // ══ SMT1-UI V5.3 T1 前端半边：基准任务下拉 + run 卡溯源展示（静态断言）══
  section('SMT1-UI 推演向导基准任务下拉与溯源展示 (T1 UI)');
  {
    const pscT1 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT1-UI-1 向导「从级别」后含基准任务下拉，onchange 走无参 handler', () => {
      assert(/id="suBasisTask"/.test(pscT1), '应存在 #suBasisTask 下拉');
      // P1-4 事件委托迁移：内联 onchange → gwAction.on('change', …)。断言原意不变：
      // 该下拉必须绑到 scaleupOnBasisTaskChange 且**无参**（design-lint H4）——
      // gwAction.on 后不跟任何参数即"无参"，参数会被序列化进 data-action-args。
      assert(/gwAction\.on\('change',\s*'scaleup\.onBasisTaskChange'\)/.test(pscT1), '基准任务下拉应绑定无参 change 委托（design-lint H4）');
      assert(/'scaleup\.onBasisTaskChange':\s*function\s*\(\)\s*\{\s*scaleupOnBasisTaskChange\(\);/.test(pscT1), 'scaleup.onBasisTaskChange 必须注册且无参转调 scaleupOnBasisTaskChange');
      const fromIdx = pscT1.indexOf('id="suFrom"');
      const basisIdx = pscT1.indexOf('id="suBasisTask"');
      const toIdx = pscT1.indexOf('id="suTo"');
      assert(fromIdx >= 0 && basisIdx > fromIdx && toIdx > basisIdx, '基准任务下拉应位于从级别之后、到级别之前');
    });

    await t('SMT1-UI-2 scaleupLoadBasisTasks 调用 listBasisTasks 并人语渲染 task_name · 日期', () => {
      const m = pscT1.match(/window\.scaleupLoadBasisTasks\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupLoadBasisTasks 函数体');
      const body = m[0];
      assert(/listBasisTasks\(/.test(body), '应调用 window.api.scaleup.listBasisTasks');
      assert(/escapeHtml\(label\)/.test(body), '选项文案应经 escapeHtml 转义');
      assert(/该级别暂无任务/.test(body), '空列表应有人语禁用态提示');
    });

    await t('SMT1-UI-3 scaleupRun 收集 basis_task_id 且解析失败不传', () => {
      const m = pscT1.match(/window\.scaleupRun\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRun 函数体');
      const body = m[0];
      assert(/basis_task_id/.test(body), 'scaleupRun 应收集 basis_task_id');
      assert(/isFinite\(basisTaskId\)/.test(body), '未选/解析失败应判 isFinite 后再决定是否附带');
    });

    await t('SMT1-UI-4 run 卡片按需展示基准任务/模型版本/ci_k_used·外推上限（历史 null 不显示空标签）', () => {
      const m = pscT1.match(/window\.scaleupRenderRunsBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderRunsBox 函数体');
      const body = m[0];
      assert(/basis_task_id != null/.test(body), '基准任务标签应仅在非空时渲染');
      assert(/model_version \? /.test(body), '模型版本标签应仅在非空时渲染');
      assert(/ci_k_used != null/.test(body) && /extrapolation_limit_used != null/.test(body), 'ci_k_used/extrapolation_limit_used 应分别判空后合并展示');
      assert(/_scaleupBasisTasksMap\[/.test(body), '基准任务名应优先用已加载映射兜底显示，不逐 run 发请求');
    });
  }

  // ══ SMT2 V5.3 T2 推演→实测→对比→校准闭环（后端半边，全离线可测）══════════
  section('SMT2 V5.3 T2 实测回录·命中率·候选实测 (T2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT2 = null;
    try { ({ scaleupService: scaleSvcT2 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT2) {
      for (let _i = 0; _i < 5; _i++) skip('SMT2 依赖缺失');
    } else {
      const stampT2 = Date.now();
      const pcT2 = 'SMT2_PC_' + stampT2;
      const createdProjT2 = [];
      const createdTaskT2 = [];
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcT2, 'SMT2工艺');
      // 手工造 run：直接 INSERT predict_json（两个目标，CI 名义区间），可控命中/未命中
      const mkRunT2 = (projectId, predict, opts) => {
        const o = opts || {};
        const r = zdb.prepare(
          'INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)'
        ).run(projectId, o.from || 'lab', o.to || 'prod', o.ratio == null ? 10 : o.ratio, JSON.stringify(predict), 0, '{}');
        return Number(r.lastInsertRowid);
      };
      const cleanupT2 = () => {
        for (const id of createdTaskT2) { try { zdb.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
        for (const pid of createdProjT2) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(pid); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(pid); } catch (_) {}
        }
        try { zdb.prepare('DELETE FROM process_defs WHERE process_code=?').run(pcT2); } catch (_) {}
      };
      // 两目标：smt2_y1 CI[8,12]，smt2_y2 CI[40,60]
      const predT2 = () => ({
        smt2_y1: { mean: 10, ci_low: 8, ci_high: 12, base_q10: 8, base_q90: 12 },
        smt2_y2: { mean: 50, ci_low: 40, ci_high: 60, base_q10: 40, base_q90: 60 },
      });

      await t('SMT2-1 recordActuals 合法回录：actual_json/verified_at 落库且键规范化', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 rec ' + stampT2 });
        createdProjT2.push(proj.id);
        const runId = mkRunT2(proj.id, predT2());
        const res = scaleSvcT2.recordActuals({ run_id: runId, actuals: {
          smt2_y1: { value: 10.5, measured_at: '', source_task_id: '', source_type: 'manual_entry', source_reason: 'SMT 基线手工回录' },
          smt2_y2: { value: 55, measured_at: '2026-07-11 08:00:00', source_task_id: 42, source_type: 'manual_entry', source_reason: 'SMT 基线手工回录' },
        } });
        assertEq(res.run_id, runId, '返回 run_id 应一致');
        assert(res.verified_at && res.verified_at.length > 0, 'verified_at 应有值');
        assertEq(res.actuals.smt2_y1.value, 10.5, 'y1 value 规范化');
        assertEq(res.actuals.smt2_y1.measured_at, null, '空字符串 measured_at→null');
        assertEq(res.actuals.smt2_y1.source_task_id, null, '空 source_task_id→null');
        assertEq(res.actuals.smt2_y2.source_task_id, 42, '数值 source_task_id 保留');
        const row = zdb.prepare('SELECT actual_json, verified_at FROM scaleup_runs WHERE id=?').get(runId);
        assertNotNull(row.actual_json, 'actual_json 应落库');
        assertNotNull(row.verified_at, 'verified_at 应落库');
        const parsed = JSON.parse(row.actual_json);
        assert('smt2_y1' in parsed && 'smt2_y2' in parsed, '落库键应规范化');
        // 覆盖语义：二次回录只留 y1
        const res2 = scaleSvcT2.recordActuals({ run_id: runId, actuals: { smt2_y1: { value: 9, source_type: 'manual_entry', source_reason: 'SMT 覆盖回录' } } });
        assert(!('smt2_y2' in res2.actuals), '重复回录应整体覆盖（y2 被清除）');
      });

      await t('SMT2-2 未知字段码 → 整体拒绝且错误含有效目标提示', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 unknown ' + stampT2 });
        createdProjT2.push(proj.id);
        const runId = mkRunT2(proj.id, predT2());
        let threw = false, msg = '';
        try {
          scaleSvcT2.recordActuals({ run_id: runId, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 未知字段验证' }, smt2_bad: { value: 1, source_type: 'manual_entry', source_reason: 'SMT 未知字段验证' } } });
        } catch (e) { threw = true; msg = e.message; }
        assert(threw, '含未知字段应抛错');
        assert(/smt2_bad/.test(msg), '错误应指名未知字段');
        assert(/smt2_y1/.test(msg) && /smt2_y2/.test(msg), '错误应列出有效目标');
        const row = zdb.prepare('SELECT actual_json FROM scaleup_runs WHERE id=?').get(runId);
        assert(row.actual_json == null, '整体拒绝：不应有任何落库');
      });

      await t('SMT2-3 命中率聚合：两 run 一中一外，samples/hits/rate 精确', () => {
        const proj = scaleSvcT2.createProject({ name: 'SMT2 hit ' + stampT2 });
        createdProjT2.push(proj.id);
        const runA = mkRunT2(proj.id, predT2());
        const runB = mkRunT2(proj.id, predT2());
        // runA: y1=10(命中[8,12]) y2=100(未命中[40,60]) → 2 样本 1 命中
        scaleSvcT2.recordActuals({ run_id: runA, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' } } });
        // runB: y1=8(命中边界) y2=45(命中) → 2 样本 2 命中
        scaleSvcT2.recordActuals({ run_id: runB, actuals: { smt2_y1: { value: 8, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' }, smt2_y2: { value: 45, source_type: 'manual_entry', source_reason: 'SMT 命中率测试' } } });
        const summary = scaleSvcT2.getProjectSummary(proj.id);
        assertNotNull(summary.hit_rate, 'summary 应含 hit_rate');
        assertEq(summary.hit_rate.samples, 4, '总样本 4');
        assertEq(summary.hit_rate.hits, 3, '命中 3');
        assertEq(summary.hit_rate.rate, 0.75, 'rate=3/4');
      });

      await t('SMT2-4 samples<3 → rate=null；rate<0.8 → ci_k_hint 含「调大」语义', () => {
        // 场景一：单 run 2 样本 → samples<3 → rate=null
        const projA = scaleSvcT2.createProject({ name: 'SMT2 few ' + stampT2 });
        createdProjT2.push(projA.id);
        const runFew = mkRunT2(projA.id, predT2());
        scaleSvcT2.recordActuals({ run_id: runFew, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT 样本数测试' }, smt2_y2: { value: 50, source_type: 'manual_entry', source_reason: 'SMT 样本数测试' } } });
        const sumA = scaleSvcT2.getProjectSummary(projA.id);
        assertEq(sumA.hit_rate.samples, 2, '2 样本');
        assertEq(sumA.hit_rate.rate, null, 'samples<3 → rate=null');
        assertEq(sumA.hit_rate.ci_k_hint, null, 'rate=null 时 ci_k_hint=null');
        assertEq(sumA.hit_rate.ci_k_hint_item, null, 'rate=null 时结构化 ci_k_hint_item=null');
        // 场景二：4 样本 2 命中 → rate=0.5<0.8 → 建议调大
        const projB = scaleSvcT2.createProject({ name: 'SMT2 low ' + stampT2 });
        createdProjT2.push(projB.id);
        const r1 = mkRunT2(projB.id, predT2());
        const r2 = mkRunT2(projB.id, predT2());
        scaleSvcT2.recordActuals({ run_id: r1, actuals: { smt2_y1: { value: 10, source_type: 'manual_entry', source_reason: 'SMT CI 测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT CI 测试' } } });
        scaleSvcT2.recordActuals({ run_id: r2, actuals: { smt2_y1: { value: 8, source_type: 'manual_entry', source_reason: 'SMT CI 测试' }, smt2_y2: { value: 100, source_type: 'manual_entry', source_reason: 'SMT CI 测试' } } });
        const sumB = scaleSvcT2.getProjectSummary(projB.id);
        assertEq(sumB.hit_rate.samples, 4, '4 样本');
        assertEq(sumB.hit_rate.hits, 2, '2 命中');
        assertEq(sumB.hit_rate.rate, 0.5, 'rate=0.5');
        assert(/调大/.test(sumB.hit_rate.ci_k_hint || ''), 'ci_k_hint 应含「调大」建议');
        assertEq(sumB.hit_rate.ci_k_hint_item && sumB.hit_rate.ci_k_hint_item.tpl, 'CI 名义覆盖≥80% 而实测命中率仅 {rate}%，区间偏窄，建议调大 scaleup_ci_k', 'ci_k_hint 应同步返回稳定 i18n 模板');
        assertEq(sumB.hit_rate.ci_k_hint_item && sumB.hit_rate.ci_k_hint_item.params.rate, '50.0', 'ci_k_hint i18n 参数应与中文 fallback 一致');
      });

      await t('SMT2-5 getActualCandidates：只返回目标键交集；to 级未绑定 → 抛错', () => {
        // 造 to 级工艺 + 任务 + product 结果值（列名 actual_value_number）
        const tk = taskRepo
          ? taskRepo.createTask({ task_name: 'SMT2候选', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'SMT2', target_summary: 'cand' })
          : null;
        assertNotNull(tk, 'taskRepo 应可用');
        createdTaskT2.push(tk.id);
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(pcT2, tk.id);
        const insP = zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)');
        insP.run(tk.id, 'smt2_y1', 'SMT2产物1', 11);           // 在目标集内
        insP.run(tk.id, 'smt2_noise', 'SMT2噪声', 999);        // 不在目标集内 → 应剔除
        const proj = scaleSvcT2.createProject({ name: 'SMT2 cand ' + stampT2 });
        createdProjT2.push(proj.id);
        scaleSvcT2.upsertLevel({ project_id: proj.id, level: 'prod', process_code: pcT2, scale_basis: { volume_m3: 10 } });
        const runId = mkRunT2(proj.id, predT2(), { to: 'prod' });
        const cand = scaleSvcT2.getActualCandidates(runId, tk.id);
        assertEq(cand.task.id, tk.id, '返回指定任务');
        assertEq(cand.candidates.smt2_y1, 11, '目标内字段返回');
        assert(!('smt2_noise' in cand.candidates), '非目标字段应剔除');
        // to 级未绑定工艺 → 抛错
        const proj2 = scaleSvcT2.createProject({ name: 'SMT2 nobind ' + stampT2 });
        createdProjT2.push(proj2.id);
        const run2 = mkRunT2(proj2.id, predT2(), { to: 'prod' });
        let threw = false;
        try { scaleSvcT2.getActualCandidates(run2); } catch (_) { threw = true; }
        assert(threw, 'to 级未绑定工艺应抛错');
      });

      cleanupT2();
    }
  }

  // ══ SMT2-UI V5.3 T2 前端半边：回录实测入口/命中标签/驾驶舱命中率（静态断言）══
  section('SMT2-UI 回录实测·命中标签·驾驶舱命中率 (T2 UI)');
  {
    const pscT2ui = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT2-UI-1 run 卡回录实测入口已接线（canManage 才渲染，走 scaleupShowActualsModal(run.id)）', () => {
      assert(/window\.scaleupShowActualsModal\s*=\s*function\(runId\)/.test(pscT2ui), '应存在 window.scaleupShowActualsModal(runId) 定义');
      const btnMatch = pscT2ui.match(/var actualsBtn = \(canManage[\s\S]*?\);/);
      assertNotNull(btnMatch, '应能定位 actualsBtn 组装语句');
      // P1-4 事件委托迁移：内联 onclick → gwAction。原意不变：回录按钮绑 run.id。
      assert(/gwAction\('scaleup\.showActualsModal',\s*run\.id\)/.test(btnMatch[0]), '回录按钮应绑定 scaleup.showActualsModal 并携带 run.id');
      assert(/canManage/.test(btnMatch[0]), '回录按钮应受 canManage 门控');
    });

    await t('SMT2-UI-2 弹窗行编辑用 gwFieldLabel 人语化字段，非裸 JSON 输入', () => {
      const m = pscT2ui.match(/window\.scaleupShowActualsModal\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupShowActualsModal 函数体');
      const body = m[0];
      assert(/window\.gwFieldLabel\(fc\)/.test(body), '目标字段行应显示 gwFieldLabel 人语名');
      assert(/type="number" class="form-input su-actual-val"/.test(body), '实测值应为结构化 number 输入（非 textarea/JSON）');
      assert(/type="date" class="form-input su-actual-date"/.test(body), '测定日期应为结构化 date 输入');
      assert(!/<textarea[^>]*suActuals/.test(body), '禁止裸 JSON textarea 输入');
    });

    await t('SMT2-UI-3 run 卡预测 vs 实测：命中/未命中按 CI 区间分别打 success/danger 标签', () => {
      const m = pscT2ui.match(/window\.scaleupRenderRunsBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderRunsBox 函数体');
      const body = m[0];
      assert(/av >= ciLow && av <= ciHigh/.test(body), '命中判定应为 ci_low ≤ actual ≤ ci_high');
      assert(/hit === true \? 'tag-success' : \(hit === false \? 'tag-danger' : ''\)/.test(body), '命中/未命中应分别渲染 tag-success/tag-danger 标签样式（R4 阶段二迁移长类名）');
      assert(/已回录/.test(body) && /run\.verified_at/.test(body), '已回录的 run 卡应展示「已回录」标签与 verified_at');
    });

    await t('SMT2-UI-4 驾驶舱消费 hit_rate：samples<3 显示数据不足，否则展示 rate/hits/samples', () => {
      assert(/_scaleupRenderHitRateCard\(data\.hit_rate\)/.test(pscT2ui), '驾驶舱内容应调用 _scaleupRenderHitRateCard(data.hit_rate)');
      const m = pscT2ui.match(/function _scaleupRenderHitRateCard\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _scaleupRenderHitRateCard 函数体');
      const body = m[0];
      assert(/samples < 3 \|\| rate === null/.test(body), 'samples<3 或 rate 为 null 应判定为数据不足');
      assert(/hr\.hits/.test(body) && /samples/.test(body), '应展示 hits/samples 明细');
      assert(/hr\.ci_k_hint/.test(body), 'ci_k_hint 非空时应展示提示文案');
    });
  }
}

module.exports = { run: runSimulationFeedback };

