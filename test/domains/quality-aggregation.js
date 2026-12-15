'use strict';

/**
 * V6.3 Q1：语料质量评分与推演族聚合测试域（SMF1/SMD1/SMF2/SMD1-UI）。
 */
async function runQualityAggregation({
  R, path, fs, db, dbMod, taskRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ══ SMF1 V5.4 F1 语料质量评分（全离线、自清理）══════════════════════════
  section('SMF1 V5.4 F1 语料质量评分');
  {
    let corpusF1 = null;
    try { ({ distillationCorpusRepository: corpusF1 } = require(path.join(R, 'dist/repositories/distillation-corpus-repository'))); } catch (_) { /* skip */ }
    if (!db || !corpusF1) {
      for (let _i = 0; _i < 5; _i++) skip('SMF1 依赖缺失（distillation-corpus-repository）');
    } else {
      db.exec('SAVEPOINT q163_smf1'); // 连同合成反馈产生的工作流记录一起回滚
      const stamp = Date.now(); const taskIds = []; const corpusUuids = [];
      const mkTask = (name) => {
        const r = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
          .run('SMF1-' + name + '-' + stamp, name, 'current_optimization', 'manual', 'normal', 'smf1', 'SMF1');
        const id = Number(r.lastInsertRowid); taskIds.push(id); return id;
      };
      const addRec = (taskId, status, suffix) => db.prepare("INSERT INTO recommendations (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(taskId, 'SMF1-R-' + suffix + '-' + stamp, 'parameter_adjustment', 'quality', 'smf1', 'process_parameter', 'smf1_field', 'SMF1字段', 'increase', status);
      const addCorpus = (params) => { const row = corpusF1.create(params); corpusUuids.push(row.corpus_uuid); return row; };
      try {
        const scoreTask = mkTask('默认评分');
        addRec(scoreTask, 'accepted', 'accepted'); addRec(scoreTask, 'rejected', 'rejected');
        db.prepare("INSERT INTO execution_feedbacks (task_id,feedback_user,sample_class) VALUES (?,?,'A')").run(scoreTask, 'SMF1');
        const scoreEntry = addCorpus({ task_id: scoreTask, preferred_label: 'a' });
        await t('SMF1-1 默认权重按最终决策、A 类反馈和人工偏好正确打分', () => {
          corpusF1.recalcQualityScores({ base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10 });
          assertEq(corpusF1.getByUuid(scoreEntry.corpus_uuid).quality_score, 80, '50+20-15+15+10 应为 80');
        });
        await t('SMF1-2 自定义权重立即生效', () => {
          corpusF1.recalcQualityScores({ base:10, adopted:3, rejected:-2, class_a:4, class_b:0, class_c:0, verified:1 });
          assertEq(corpusF1.getByUuid(scoreEntry.corpus_uuid).quality_score, 16, '10+3-2+4+1 应为 16');
        });
        await t('SMF1-3 分数边界固定 clamp 到 0–100', () => {
          const highTask = mkTask('上界'); const lowTask = mkTask('下界');
          for (let i = 0; i < 4; i++) { addRec(highTask, 'accepted', 'high'+i); addRec(lowTask, 'rejected', 'low'+i); }
          const high = addCorpus({ task_id: highTask }); const low = addCorpus({ task_id: lowTask });
          corpusF1.recalcQualityScores({ base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10 });
          assertEq(corpusF1.getByUuid(high.corpus_uuid).quality_score, 100, '高分应封顶 100');
          assertEq(corpusF1.getByUuid(low.corpus_uuid).quality_score, 0, '低分应保底 0');
        });
        await t('SMF1-4 SFT/DPO 导出 minScore 过滤已评分低分，同时保留 NULL 分', () => {
          const task_id = require('../fixtures/q163-corpus').qualify(db, mkTask('导出'));
          const sftGood = addCorpus({ task_id, usable_for_sft:true, system_prompt:'s', desensitized_prompt:'good', cloud_response_full:'good' });
          const sftLow = addCorpus({ task_id, usable_for_sft:true, system_prompt:'s', desensitized_prompt:'low', cloud_response_full:'low' });
          const sftNull = addCorpus({ task_id, usable_for_sft:true, system_prompt:'s', desensitized_prompt:'null', cloud_response_full:'null' });
          const dpoGood = addCorpus({ task_id, usable_for_dpo:true, desensitized_prompt:'good', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          const dpoLow = addCorpus({ task_id, usable_for_dpo:true, desensitized_prompt:'low', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          const dpoNull = addCorpus({ task_id, usable_for_dpo:true, desensitized_prompt:'null', candidate_a:'a', candidate_b:'b', preferred_label:'a' });
          db.prepare('UPDATE distillation_corpus SET quality_score=80 WHERE corpus_uuid IN (?,?)').run(sftGood.corpus_uuid, dpoGood.corpus_uuid);
          db.prepare('UPDATE distillation_corpus SET quality_score=20 WHERE corpus_uuid IN (?,?)').run(sftLow.corpus_uuid, dpoLow.corpus_uuid);
          const sft = corpusF1.exportSFT(50).map(x => x.corpus_uuid); const dpo = corpusF1.exportDPO(50).map(x => x.corpus_uuid);
          assert(sft.includes(sftGood.corpus_uuid) && sft.includes(sftNull.corpus_uuid) && !sft.includes(sftLow.corpus_uuid), 'SFT 应仅排除已评分低分行');
          assert(dpo.includes(dpoGood.corpus_uuid) && dpo.includes(dpoNull.corpus_uuid) && !dpo.includes(dpoLow.corpus_uuid), 'DPO 应仅排除已评分低分行');
        });
        await t('SMF1-5 重算同时写入评分时间', () => {
          const got = corpusF1.getByUuid(scoreEntry.corpus_uuid); assert(!!got.quality_scored_at, '重算后应记录 quality_scored_at');
        });
      } finally {
        for (const uuid of corpusUuids) { try { db.prepare('DELETE FROM distillation_corpus WHERE corpus_uuid=?').run(uuid); } catch (_) {} }
        for (const id of taskIds) { try { db.prepare('DELETE FROM execution_feedbacks WHERE task_id=?').run(id); db.prepare('DELETE FROM recommendations WHERE task_id=?').run(id); db.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id); } catch (_) {} }
        db.exec('ROLLBACK TO q163_smf1; RELEASE q163_smf1');
      }
    }
  }

  // ══ SMD1 V5.4 D1 推演族聚合后端（全离线、自清理）═════════════════════════
  section('SMD1 V5.4 D1 推演族聚合后端');
  {
    let scaleD1 = null;
    try { ({ scaleupService: scaleD1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (_) { /* skip */ }
    if (!db || !scaleD1) {
      for (let _i = 0; _i < 5; _i++) skip('SMD1 依赖缺失（scaleup-service）');
    } else {
      const stamp = Date.now(); let projectId = null; const fields = ['smd1_a_'+stamp, 'smd1_b_'+stamp, 'smd1_c_'+stamp];
      const predict = (factor) => JSON.stringify({
        [fields[0]]: { mean:10, ci_low:8*factor, ci_high:12*factor },
        [fields[1]]: { mean:50, ci_low:40*factor, ci_high:60*factor },
        [fields[2]]: { mean:2, ci_low:1*factor, ci_high:3*factor },
      });
      const insertRun = (from, to, tag, prediction, actual, createdAt) => Number(db.prepare('INSERT INTO scaleup_runs (project_id,from_level,to_level,predict_json,actual_json,family_tag,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(projectId, from, to, prediction, actual, tag, createdAt).lastInsertRowid);
      try {
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[0], 'SMD1收率');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[1], 'SMD1纯度');
        db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run(fields[2], 'SMD1温度');
        projectId = scaleD1.createProject({ name:'SMD1项目_'+stamp }).id;
        const actualA = JSON.stringify({ [fields[0]]:{value:10}, [fields[1]]:{value:100}, [fields[2]]:{value:2} });
        const actualB = JSON.stringify({ [fields[0]]:{value:9}, [fields[1]]:{value:40}, [fields[2]]:{value:2.5} });
        const runNullA = insertRun('lab','pilot',null,predict(1),actualA,'2026-07-01 00:00:00');
        const runNullB = insertRun('lab','pilot',null,predict(2),actualB,'2026-07-02 00:00:00');
        const runTagged = insertRun('lab','pilot','批次甲',predict(1),null,'2026-07-03 00:00:00');

        await t('SMD1-1 NULL tag 与手动 tag 按族键分组，标签列表去重', () => {
          const rows = scaleD1.getFamilySummary(projectId);
          const unnamed = rows.find(x => x.family_tag === null); const tagged = rows.find(x => x.family_tag === '批次甲');
          assert(unnamed && unnamed.run_count === 2, 'NULL tag 的两条 run 应归同族');
          assert(tagged && tagged.run_count === 1, '手动 tag 应独立成族');
          assert(scaleD1.listFamilyTags(projectId).includes('批次甲'), '标签列表应返回已有标签');
        });
        await t('SMD1-2 setFamilyTag 空串置 NULL，并保留 IPC scaleup.edit 鉴权闸', () => {
          assertEq(scaleD1.setFamilyTag(runTagged, '  新族  ').family_tag, '新族', '标签应 trim');
          assertEq(scaleD1.setFamilyTag(runTagged, '   ').family_tag, null, '空串应写为 null');
          scaleD1.setFamilyTag(runTagged, '单跑族');
          const ipc = fs.readFileSync(path.join(R, 'src', 'main', 'ipc', 'scaleup.ts'), 'utf8');
          const m = ipc.match(/ipcMain\.handle\('scaleup:setFamilyTag'[\s\S]*?\n  \}\);/);
          assertNotNull(m, '应注册 scaleup:setFamilyTag'); assert(/requireScaleupToken\(token\)/.test(m[0]), 'setFamilyTag 必须走 scaleup.edit token 鉴权');
        });
        await t('SMD1-3 命中率序列复用 T2 口径并按 created_at 正序', () => {
          const family = scaleD1.getFamilySummary(projectId).find(x => x.family_tag === null);
          assertEq(family.hit_rate_series.length, 2, '仅两条有 actual_json 的 run 应进入序列');
          assertEq(family.hit_rate_series[0].run_id, runNullA, '序列应按 created_at 升序');
          assertEq(family.hit_rate_series[0].samples, 3, '第一条三个有效样本');
          assertEq(family.hit_rate_series[0].hits, 2, '第一条两命中一越界');
          assertEq(family.hit_rate_series[0].rate, 0.6667, '第一条命中率应为 2/3');
        });
        await t('SMD1-4 首末 CI 宽度均值比与最新回录偏差 Top3 正确', () => {
          const family = scaleD1.getFamilySummary(projectId).find(x => x.family_tag === null);
          assertEq(family.ci_width_ratio, 2, '末条 CI 宽度应为首条两倍');
          assertEq(family.latest_actual_run_id, runNullB, '应取最新已回录 run');
          assertEq(family.deviation_top3[0].field_code, fields[2], '偏差 Top1 应为温度字段');
          assertEq(family.deviation_top3[0].field_name, 'SMD1温度', '字段名应来自字典');
        });
        await t('SMD1-5 空项目与单 run 族优雅缺省', () => {
          const empty = scaleD1.getFamilySummary(999999999); assert(Array.isArray(empty) && empty.length === 0, '无 run 项目应返回空数组');
          const single = scaleD1.getFamilySummary(projectId).find(x => x.run_count === 1);
          assertEq(single.ci_width_ratio, null, '单 run 无 CI 比值');
          assertEq(single.latest_actual_run_id, null, '无回录 run 应无最新回录');
          assertEq(single.deviation_top3.length, 0, '无回录应无偏差 Top3');
        });
      } finally {
        if (projectId) { try { db.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(projectId); db.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(projectId); db.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectId); } catch (_) {} }
        for (const field of fields) { try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field); } catch (_) {} }
      }
    }
  }

  // ══ SMF2 V5.4 F2 飞轮健康度四卡聚合（全离线、自清理、按 before/after 差量断言以容忍共享库既有数据）══
  section('SMF2 V5.4 F2 飞轮健康度四卡聚合');
  {
    let corpusF2 = null;
    try { ({ distillationCorpusRepository: corpusF2 } = require(path.join(R, 'dist/repositories/distillation-corpus-repository'))); } catch (_) { /* skip */ }
    if (!db || !corpusF2) {
      for (let _i = 0; _i < 4; _i++) skip('SMF2 依赖缺失（distillation-corpus-repository）');
    } else {
      const iso = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 3600 * 1000).toISOString();
      db.exec('SAVEPOINT q163_smf2');
      let qualifiedTask;
      const addRaw = (daysAgo, validated, score) => {
        if (validated && !qualifiedTask) qualifiedTask = require('../fixtures/q163-corpus').qualify(db);
        const row = corpusF2.create(validated ? { task_id: qualifiedTask, usable_for_sft: true, cloud_response_full: 'Q163' } : {});
        db.prepare('UPDATE distillation_corpus SET created_at=?, quality_score=? WHERE corpus_uuid=?')
          .run(iso(daysAgo), score === undefined ? null : score, row.corpus_uuid);
        return row;
      };
      try {
        await t('SMF2-1 周分桶边界：30 天整数边界剔除，29.5 天计入最早桶，最近计入末桶', () => {
          const before = corpusF2.flywheelStats();
          addRaw(0.1, false);   // 最近桶（末位）
          addRaw(29.5, false);  // 最早桶（首位，仍在 30 天窗口内）
          addRaw(30.5, false);  // 超 30 天，不计入任一分桶，但仍计入 total
          const after = corpusF2.flywheelStats();
          assertEq(after.weekly_buckets.length, 5, '应固定输出 5 个分桶');
          assertEq(after.weekly_buckets[4].count - before.weekly_buckets[4].count, 1, '0.1 天前应计入最近（末位）分桶');
          assertEq(after.weekly_buckets[0].count - before.weekly_buckets[0].count, 1, '29.5 天前应计入最早（首位）分桶');
          const bucketDelta = after.weekly_buckets.reduce((s, b, i) => s + b.count - before.weekly_buckets[i].count, 0);
          assertEq(bucketDelta, 2, '超 30 天的一条不应计入任何分桶');
          assertEq(after.total - before.total, 3, '三条均应计入 total（total 不受 30 天窗口限制）');
        });
        await t('SMF2-2 验证率 = validated ÷ total，且与实际计数自洽', () => {
          const before = corpusF2.flywheelStats();
          addRaw(1, true);
          addRaw(1, true);
          addRaw(1, false);
          const after = corpusF2.flywheelStats();
          assertEq(after.validated - before.validated, 2, '应新增 2 条已验证');
          assertEq(after.total - before.total, 3, '应新增 3 条总数');
          assert(after.validation_rate !== null, '总数 > 0 时验证率不应为 null');
          const expected = after.validated / after.total;
          assert(Math.abs(after.validation_rate - expected) < 1e-9, '验证率必须等于 validated/total');
        });
        await t('SMF2-3 分数分布高≥70/中40-69/低<40/未评分四段互斥且计数正确', () => {
          const before = corpusF2.flywheelStats();
          addRaw(1, false, 70);   // 高（边界值）
          addRaw(1, false, 69.9); // 中
          addRaw(1, false, 40);   // 中（边界值）
          addRaw(1, false, 39.9); // 低
          addRaw(1, false, undefined); // 未评分
          const after = corpusF2.flywheelStats();
          assertEq(after.score_distribution.high - before.score_distribution.high, 1, '70 分应计入高分段');
          assertEq(after.score_distribution.mid - before.score_distribution.mid, 2, '[40,70) 应计入中分段（含 40 边界）');
          assertEq(after.score_distribution.low - before.score_distribution.low, 1, '<40 应计入低分段');
          assertEq(after.score_distribution.unscored - before.score_distribution.unscored, 1, 'NULL 分应计入未评分段');
        });
        await t('SMF2-4 空库缺省：validation_rate 除零防御 + 分数分布 SUM(NULL) 兜底为 0', () => {
          const src = fs.readFileSync(path.join(R, 'src', 'repositories', 'distillation-corpus-repository.ts'), 'utf8');
          // ⚠ 同 mechanism-governance 的教训：`\n}\n` 这类带尾随换行的锚点在 CRLF 工作区必失配，
          //   而 `core.autocrlf=true` 下任何一次 checkout 都会让它变成 CRLF。行尾无关才守得住。
          const m = src.match(/flywheelStats\(\)[\s\S]*?\n}\r?\n\r?\nexport const distillationCorpusRepository/);
          assertNotNull(m, '应能定位 flywheelStats 函数体');
          assert(/total > 0 \? validated \/ total : null/.test(m[0]), 'total=0 时 validation_rate 必须优雅返回 null 而非 NaN/Infinity');
          assert(/scoreRow\.(high|mid|low|unscored) \|\| 0/.test(m[0]), '分数分布各段必须对 SUM() 可能的 NULL 做 || 0 兜底');
          const stats = corpusF2.flywheelStats();
          assert(Array.isArray(stats.weekly_buckets) && stats.weekly_buckets.length === 5, '任意库状态下都应固定返回 5 个分桶且不抛错');
        });
      } finally {
        db.exec('ROLLBACK TO q163_smf2; RELEASE q163_smf2');
      }
    }
  }

  // ══ SMD1-UI V5.4 D1 推演族聚合前端（静态断言级，对照 SMM5-UI 风格）══════════
  section('SMD1-UI V5.4 D1 推演族聚合前端');
  {
    const pageScaleupSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
    const pageDashSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');

    await t('SMD1-UI-1 放大中心 run 卡族标签展示与设置入口均 escapeHtml，写入前置 scaleup.edit token', () => {
      const m = pageScaleupSrc.match(/window\.scaleupSaveFamilyTag\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupSaveFamilyTag 函数体');
      assert(/ensureScaleupToken\(\)/.test(m[0]), '保存族标签前必须先取 scaleup.edit Capability Token');
      assert(/setFamilyTag\(runId, tag \|\| null, tok\)/.test(m[0]), '应调用 window.api.scaleup.setFamilyTag 并传入 token');
      const tagM = pageScaleupSrc.match(/var familyTagTag = run\.family_tag[\s\S]*?;/);
      assertNotNull(tagM, '应能定位族标签展示片段');
      assert(/escapeHtml\(String\(run\.family_tag\)\)/.test(tagM[0]), '族标签动态值必须 escapeHtml');
    });

    await t('SMD1-UI-2 项目族汇总面板消费 familySummary 并按 CI 收窄公式换算百分比', () => {
      const m = pageScaleupSrc.match(/window\.scaleupRenderFamilySummaryBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderFamilySummaryBox 函数体');
      assert(/window\.api\.scaleup\.familySummary\(projectId\)/.test(m[0]), '应调用 familySummary(projectId) 按当前项目过滤');
      assert(/Math\.round\(\(1 - f\.ci_width_ratio\) \* 100\)/.test(m[0]), 'CI 收窄百分比应为 (1-比值)×100%');
      assert(/f\.ci_width_ratio == null\) \? t\('未收窄'\)/.test(m[0]), 'ci_width_ratio 为 null 时应显示「未收窄」而非崩溃');
    });

    await t('SMD1-UI-3 无族空态使用 gwEmpty 优雅缺省而非裸文案', () => {
      const m = pageScaleupSrc.match(/window\.scaleupRenderFamilySummaryBox\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 scaleupRenderFamilySummaryBox 函数体');
      assert(/gwEmpty\(\{/.test(m[0]), '无族时应走 gwEmpty 组件而非手写空态');
    });

    await t('SMD1-UI-4 驾驶舱族速览：run_count≥2 过滤、最多 5 族、点击行跳转带 projectId 上下文', () => {
      const m = pageDashSrc.match(/function _dashFamilyRowsHtml\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _dashFamilyRowsHtml 函数体');
      const body = m[0];
      assert(/f\.run_count >= 2/.test(body), '族速览必须过滤 run_count≥2');
      assert(/\.slice\(0, 5\)/.test(body), '族速览最多展示 5 族');
      assert(/gwAction\('dash\.openScaleupProject', pid\)/.test(body), '点击行应通过 dash.openScaleupProject 委托携带项目 ID（pid）跳转');
      assert(/escapeHtml\(String\(f\.from_level/.test(body), '族名动态值必须 escapeHtml');
      const openM = pageScaleupSrc.match(/window\.openScaleupProject\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(openM, '应能定位 openScaleupProject 函数体');
      assert(/switchPage\('page-scaleup-center'\)/.test(openM[0]), '应跳转放大推演中心');
    });

    await t('SMD1-UI-5 命中率迷你折线用 Canvas 绘制，无回录数据时不渲染 canvas 而显示占位文案', () => {
      const sparkM = pageDashSrc.match(/function _dashFamilySparkline\([\s\S]*?\n}/);
      assertNotNull(sparkM, '应能定位 _dashFamilySparkline 函数体');
      assert(/getContext\('2d'\)/.test(sparkM[0]), '应使用 Canvas 2D 上下文绘制迷你折线');
      const rowsM = pageDashSrc.match(/function _dashFamilyRowsHtml\([\s\S]*?\n}/);
      assert(/hasSeries[\s\S]*?<canvas/.test(rowsM[0]) && /t\('未回录'\)/.test(rowsM[0]), '无回录序列时应显示「未回录」占位而非空 canvas');
    });
  }

}

module.exports = { run: runQualityAggregation };

