'use strict';

/** S41 ?????? S42 ?????????????? S41 ???? db ??? */
async function run(ctx) {
  let { db } = ctx;
  const {
    R, path, testDir, dbMod, load, auditRepo, routingRepo, corpusRepo,
    graphRepo, taskRepo, section, t, skip, assert, assertEq, assertNotNull,
  } = ctx;

  section('S41 P3-1 两段式调用（DB 列 / 配置往返 / 语料分段 / 诊断解析）');
  {
    // S40 用 initDatabase 创建并关闭了 g0_fresh.db，污染了 getDatabase() 单例 → 恢复主库
    try { db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); } catch(_){}
    let emcs=null;
    load('emcSvc', ()=>{ ({externalModelCallService:emcs} = require(path.join(R,'dist/services/external-model-call-service'))); });

    // 列存在性（迁移 / CREATE TABLE 双写）
    await t('S41-1 ai_routing_config.call_mode 列存在且默认 single', ()=>{
      const cols = db.prepare("PRAGMA table_info(ai_routing_config)").all().map(c=>c.name);
      assert(cols.includes('call_mode'), 'call_mode 列应存在');
      const cfg = routingRepo.getConfig();
      assert(cfg.call_mode==='single' || cfg.call_mode==='two_stage', 'call_mode 应为合法枚举');
    });
    await t('S41-2 distillation_corpus.call_stage / decision_snapshots.diagnosis_json 列存在', ()=>{
      const cc = db.prepare("PRAGMA table_info(distillation_corpus)").all().map(c=>c.name);
      const ds = db.prepare("PRAGMA table_info(decision_snapshots)").all().map(c=>c.name);
      assert(cc.includes('call_stage'), 'corpus.call_stage 列应存在');
      assert(ds.includes('diagnosis_json'), 'snapshot.diagnosis_json 列应存在');
    });

    // 配置往返
    await t('S41-3 routing setConfig call_mode 往返 + 回滚', ()=>{
      routingRepo.setConfig({ call_mode: 'two_stage' }, 'test');
      assertEq(routingRepo.getConfig().call_mode, 'two_stage', 'call_mode 已切两段式');
      routingRepo.setConfig({ call_mode: 'single' }, 'test-rollback');
      assertEq(routingRepo.getConfig().call_mode, 'single', '已回滚单段');
    });

    // 语料分段标记
    if(!corpusRepo){ skip('corpusRepo 未加载'); }
    else {
      await t('S41-4 corpus.create call_stage=diagnosis 落库', ()=>{
        const e = corpusRepo.create({ task_id: null, cloud_response_full: '{"summary":"x"}', call_stage: 'diagnosis', desens_state: 'desensitized' });
        assertEq(e.call_stage, 'diagnosis', 'call_stage 应为 diagnosis');
        const e2 = corpusRepo.create({ task_id: null, cloud_response_full: '{}' });
        assertEq(e2.call_stage, 'single', '未指定时默认 single');
      });
    }

    // 快照诊断块
    if(!auditRepo){ skip('auditRepo 未加载'); }
    else {
      await t('S41-5 createDecisionSnapshot diagnosis_json 落库 + 可读回', ()=>{
        const sid = 'p31-snap-'+Date.now();
        // 需一个真实任务 id（外键）；复用前面段落创建的任意任务
        const anyTask = db.prepare("SELECT id FROM analysis_tasks ORDER BY id LIMIT 1").get();
        if(!anyTask){ throw new Error('无可用任务做外键'); }
        const diagJson = JSON.stringify({ anomalies:[{field:'F_0001',observation:'偏高',severity:'high'}], root_cause_ranking:[{cause:'进料波动',confidence:0.8}], summary:'测试诊断' });
        auditRepo.createDecisionSnapshot({ snapshot_id: sid, task_id: anyTask.id, diagnosis_json: diagJson });
        const row = db.prepare("SELECT diagnosis_json FROM decision_snapshots WHERE snapshot_id=?").get(sid);
        assertNotNull(row, '快照应已写入');
        assertEq(JSON.parse(row.diagnosis_json).summary, '测试诊断', 'diagnosis_json 应可读回');
      });
    }

    // 诊断解析纯函数（private，dist 为普通 JS 可下标访问）
    if(!emcs){ skip('externalModelCallService 未加载'); }
    else {
      await t('S41-6 parseDiagnosis 正常解析（markdown 围栏 + 括号配平）', ()=>{
        const txt = '这是诊断：\n```json\n{"anomalies":[{"field":"F_0001","observation":"偏高","severity":"high"}],"root_cause_ranking":[{"cause":"进料波动","confidence":0.9,"related_fields":["F_0002"]}],"summary":"塔顶温度偏高"}\n```\n（完）';
        const d = emcs['parseDiagnosis'](txt);
        assertNotNull(d, '应解析出诊断对象');
        assertEq(d.anomalies.length, 1, '1 条异常');
        assertEq(d.root_cause_ranking.length, 1, '1 条根因');
        assertEq(d.summary, '塔顶温度偏高', '摘要正确');
      });
      await t('S41-7 parseDiagnosis 无信号/垃圾 → null', ()=>{
        assertEq(emcs['parseDiagnosis'](''), null, '空串 → null');
        assertEq(emcs['parseDiagnosis']('没有任何 JSON'), null, '无 JSON → null');
        assertEq(emcs['parseDiagnosis']('{"foo":1}'), null, '无诊断信号 → null');
      });
      await t('S41-8 buildDiagnosisBlock 含根因与要求行', ()=>{
        const block = emcs['buildDiagnosisBlock']({ anomalies:[{field:'F_0001',observation:'偏高',severity:'high'}], root_cause_ranking:[{cause:'进料波动',confidence:0.9,related_fields:['F_0002']}], summary:'测试' });
        assert(block.indexOf('诊断结论')>=0, '应含诊断结论标题');
        assert(block.indexOf('进料波动')>=0, '应含根因文本');
        assert(block.indexOf('必须针对')>=0, '应含针对主因开方的要求行');
        assertEq(emcs['buildDiagnosisBlock'](null), '', 'null → 空串');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S42 P4-1 无量纲化脱敏通道（三源 ref / 往返精度 / ref 不外发 / 降级 / 伴生一致 / restore 审计）');
  {
    let pipeline = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !auditRepo || !graphRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 9; _i++) skip('P4-1 依赖缺失');
    } else {
      let s42Tid = null, s42TmplId = null;

      // ── 种子：任务 + 三个字段各配一种 ref 来源 + 降级字段 + 规则/模板 ──
      const REF_DESIGN = 417.35;     // S42_T：图谱节点设计温度（特征数字，便于 grep 断言）
      const VAL_T = 396.4825;        // S42_T 实测
      await t('S42-0 种子准备（节点设计值/物理极值/历史P50/规则模板）', () => {
        const tr = taskRepo.createTask({ task_name: 'P4-1无量纲化', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P4-1测试', target_summary: '无量纲化通道' });
        s42Tid = tr.id;
        // ① design 来源：节点类属性设计温度（class_attrs_json）+ 字段绑定 + 字典 standard_field_type
        xdb.prepare("INSERT OR REPLACE INTO cp_graph_nodes (node_id, node_type, display_name, class_attrs_json) VALUES ('s42-node-1','unit','S42测试塔',?)").run(JSON.stringify({ '设计温度': REF_DESIGN }));
        graphRepo.upsertField({ field_code: 'S42_T', field_name: '塔顶温度', field_category: 'process', standard_field_type: 'temperature', unit: '℃', safe_range_min: 300, safe_range_max: 450 });
        xdb.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES ('s42-node-1','S42_T')").run();
        // ② limit_mid 来源：物理极值 [100,300] → 中点 200
        xdb.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('S42_P','S42压力',100,300,'kPa',1)").run();
        graphRepo.upsertField({ field_code: 'S42_P', field_name: '塔顶压力', field_category: 'process', safe_range_min: 0, safe_range_max: 500 });
        // ③ hist_p50 来源：120 条 historian 样本 50..169 → p50≈109
        const b = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s42.csv', 's42-sha-' || hex(randomblob(8)), 120)").run();
        graphRepo.upsertField({field_code:'S42_H',field_name:'回流量',field_category:'process'});
        const readings=Array.from({length:120},(_,i)=>({sampledAt:'2026-01-01T'+String(Math.floor(i/60)).padStart(2,'0')+':'+String(i%60).padStart(2,'0')+':00',value:50+i}));
        require('../helpers/canonical-historian-fixture')(xdb,{batchId:Number(b.lastInsertRowid),processCode:'needle_coke',fieldCode:'S42_H',readings});
        // ④ S42_D：三源皆缺 → 降级
        graphRepo.upsertField({ field_code: 'S42_D', field_name: '降级参数', field_category: 'process' });
        // 规则（四字段全配 dimensionless）+ 策略模板（pipeline 仅经模板应用规则）
        const ruleIds = ['S42_T','S42_P','S42_H','S42_D'].map(fc => auditRepo.upsertRuleForField('metric', fc, 'dimensionless', true).id);
        const tmpl = auditRepo.createStrategyTemplate({ template_code: 'S42_TPL', template_name: 'P4-1测试模板', scenario_type: 'general', description: '', enabled: true, rule_ids: ruleIds });
        s42TmplId = tmpl.id;
        assertNotNull(s42TmplId, '模板已建');
      });

      const mkPkg = () => ({
        layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: 'S42_T', field_name: '塔顶温度', actual_value: VAL_T, setpoint_value: 400, is_external_send: 1, unit: '℃',
            hist: { p10: 380, p50: 395, p90: 410, recent_mean: 397, n: 50 } },
          { field_code: 'S42_P', field_name: '塔顶压力', actual_value: 150, is_external_send: 1, unit: 'kPa' },
          { field_code: 'S42_H', field_name: '回流量', actual_value: 120, is_external_send: 1, unit: 't/h' },
          { field_code: 'S42_D', field_name: '降级参数', actual_value: 77.5, is_external_send: 1, unit: '%' },
        ] }] }] }],
        golden_batch_deltas: [
          { batch_label: 'G1', deltas: [`塔顶温度: 当前${VAL_T} vs 黄金410（Δ-13.5175, 偏离1.2×IQR）`],
            _delta_meta: [
              { field_code: 'S42_T', name: '塔顶温度', cur: VAL_T, gold: 410, delta: -13.5175, iqrN: 1.2 },
              { field_code: 'S42_NOMAP', name: '无映射字段', cur: 1, gold: 2, delta: -1, iqrN: null },
            ] },
          { batch_label: 'G2_旧结构无meta', deltas: ['旧结构: 当前888 vs 黄金999（Δ-111）'] },
        ],
      });

      let desens = null;
      await t('S42-1 design 来源：value/ref 比值 + _ratio 后缀 + refs 落库 + 往返<1e-6', () => {
        desens = pipeline.desensitize(s42Tid, mkPkg(), { templateId: s42TmplId });
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        const expect = Math.round((VAL_T / REF_DESIGN) * 1e6) / 1e6;
        assertEq(m.actual_value, expect, `比值 = value/ref（${m.actual_value}）`);
        assert(String(m.field_name).indexOf('_ratio') > 0, '字段名应带 _ratio 后缀');
        assert(!('setpoint_value' in m), '第 3 层白名单不携带设定值');
        assertEq(pipeline.desensitizeBoundValue(s42Tid, 'S42_T', 400), Math.round((400 / REF_DESIGN) * 1e6) / 1e6,
          '有明确依据的约束界值仍同除同一 ref');
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_T'").get(s42Tid);
        assertNotNull(refRow, 'dimensionless_refs 应有记录');
        assertEq(refRow.ref_source, 'design', 'ref 来源应为 design');
        assert(Math.abs(refRow.ref_value - REF_DESIGN) < 1e-9, 'ref 值 = 设计温度');
        // 验收①：往返误差 |sent×ref − value| < 1e-6×|value|
        assert(Math.abs(m.actual_value * REF_DESIGN - VAL_T) < 1e-6 * Math.abs(VAL_T), '往返误差 < 1e-6×|value|');
      });

      await t('S42-2 limit_mid 来源：物理极值中点为基准', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[1];
        assertEq(m.actual_value, 0.75, '150/200 = 0.75（[100,300] 中点 200）');
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_P'").get(s42Tid);
        assertEq(refRow.ref_source, 'limit_mid', 'ref 来源应为 limit_mid');
        assert(Math.abs(refRow.ref_value - 200) < 1e-9, 'ref = 极值中点 200');
        assert(Math.abs(m.actual_value * refRow.ref_value - 150) < 1e-6 * 150, '往返误差 < 1e-6');
      });

      await t('S42-3 hist_p50 来源：历史中位数为基准', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[2];
        const refRow = xdb.prepare("SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id=? AND field_code='S42_H'").get(s42Tid);
        assertNotNull(refRow, 'S42_H 应有 ref 记录');
        assertEq(refRow.ref_source, 'hist_p50', 'ref 来源应为 hist_p50');
        assert(refRow.ref_value >= 50 && refRow.ref_value <= 169, 'p50 应落在样本范围内');
        assert(Math.abs(m.actual_value * refRow.ref_value - 120) < 1e-6 * 120, '往返误差 < 1e-6');
      });

      await t('S42-4 验收②：ref 与原始值在完整外发文本中 grep 不到', () => {
        const txt = JSON.stringify(desens);
        assert(txt.indexOf('417.35') < 0, '设计基准 417.35 不应出现在外发文本');
        assert(txt.indexOf('396.4825') < 0, '原始值 396.4825 不应出现在外发文本');
        assert(txt.indexOf('"ref"') < 0 && txt.indexOf('ref_source') < 0, 'ref 参数键不应出现在外发包');
      });

      await t('S42-5 验收③：三源皆缺 → 回落可精确还原的仿射（R15：不再降级统计扰动）+ p1_refused 标记可见', () => {
        // V6.8 R15：统计扰动不用于工艺参数（建议区间须能精确还原）。三源皆缺时不再降级为 STAT_PERTURB，
        // 而是回落默认仿射并记 p1_refused；本测试原守「降级 P1 扰动 + degraded_from」，升级为守新行为，断言不删。
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[3];
        assert(typeof m.actual_value === 'number', '回落后仍为数值');
        assert(String(m.field_name).indexOf('_ratio') < 0, '回落字段不应带 _ratio 后缀');
        const row = xdb.prepare("SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S42_D' ORDER BY id DESC LIMIT 1").get(s42Tid);
        assertEq(row.strategy_type, 'P2_AFFINE', '回落映射策略应为可精确还原的 P2_AFFINE');
        const p = JSON.parse(row.strategy_params_json);
        assertEq(p.p1_refused, 'dimensionless_no_ref', '应记录 p1_refused=dimensionless_no_ref（回落原因可见）');
        assert(p.degraded_from === undefined, '不再有 degraded_from（没有降级为统计扰动）');
        const refRow = xdb.prepare("SELECT 1 AS x FROM dimensionless_refs WHERE task_id=? AND field_code='S42_D'").get(s42Tid);
        assert(!refRow, '回落字段不应有 ref 记录');
        // 该挡的仍挡：工艺参数不得再落统计扰动映射（否则建议区间留在扰动坐标里）
        const stat = xdb.prepare("SELECT COUNT(*) AS c FROM task_field_mappings WHERE task_id=? AND original_field_code='S42_D' AND strategy_type='STAT_PERTURB'").get(s42Tid);
        assertEq(stat.c, 0, '工艺参数不得出现 STAT_PERTURB 映射');
      });

      await t('S42-6 伴生一致：hist 同除 ref + 约束界值 desensitizeBoundValue 同坐标系', () => {
        const m = desens.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertNotNull(m.hist, 'S42_T 应保留 hist');
        assert(Math.abs(m.hist.p50 - Math.round((395 / REF_DESIGN) * 1e6) / 1e6) < 1e-9, 'hist.p50 = 395/ref');
        assertEq(m.hist.n, 50, 'n 原样保留');
        const bound = pipeline.desensitizeBoundValue(s42Tid, 'S42_T', 392);
        assert(Math.abs(bound - Math.round((392 / REF_DESIGN) * 1e6) / 1e6) < 1e-9, '界值 = 392/ref（同坐标系）');
      });

      await t('S42-7 黄金批次伴生：deltas 同坐标系重写 + _delta_meta 删除 + 无映射/旧结构剔除', () => {
        const gbd = desens.golden_batch_deltas;
        assertNotNull(gbd, 'golden_batch_deltas 应保留');
        assertEq(gbd.length, 1, '旧结构无 meta 的块应整块剔除');
        assert(!gbd[0]._delta_meta, '_delta_meta（绝对值）必须已删除');
        assertEq(gbd[0].deltas.length, 1, '无映射字段条目应剔除');
        const line = gbd[0].deltas[0];
        const expCur = Math.round((VAL_T / REF_DESIGN) * 1e6) / 1e6;
        assert(line.indexOf(String(expCur)) >= 0, `重写后含比值坐标当前值 ${expCur}`);
        assert(line.indexOf('396.4825') < 0 && line.indexOf('410') < 0, '不应含绝对值');
        assert(line.indexOf('1.2×IQR') >= 0, 'IQR 倍数（线性不变量）原样保留');
        assert(line.indexOf('_ratio') > 0, '无量纲化字段名带 _ratio 后缀');
      });

      await t('S42-8 restore（V2 路径）：sent×ref 还原 + DIMENSIONLESS_RESTORED 审计记 ref_source', () => {
        const resp = { recommendations: [{ suggestion_five_part: {
          action: { action_target_code: 'S42_T' },
          magnitude: { suggested_range_min: 0.93, suggested_range_max: 0.97 },
        } }] };
        const out = pipeline.restore(s42Tid, resp, 'P4-1测试');
        const mag = out.restored_json.recommendations[0].suggestion_five_part.magnitude;
        assert(Math.abs(mag.suggested_range_min - Math.round(0.93 * REF_DESIGN * 1e4) / 1e4) < 1e-9, `min 还原 ${mag.suggested_range_min}`);
        assert(Math.abs(mag.suggested_range_max - Math.round(0.97 * REF_DESIGN * 1e4) / 1e4) < 1e-9, `max 还原 ${mag.suggested_range_max}`);
        const log = xdb.prepare("SELECT detail_json FROM audit_logs WHERE action_code='DIMENSIONLESS_RESTORED' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(s42Tid);
        assertNotNull(log, '应写 DIMENSIONLESS_RESTORED 审计');
        const detail = JSON.parse(log.detail_json);
        const f = detail.fields.find(x => x.field_code === 'S42_T');
        assertEq(f.ref_source, 'design', '审计应记录 ref_source');
        assert(log.detail_json.indexOf('417.35') < 0, '审计绝不记录 ref 数值本身');
      });

      await t('S42-9 restore（扁平路径）：recommended_value × ref', () => {
        const resp = { recommendations: [{ field_code: 'S42_P', recommended_value: 0.8 }] };
        const out = pipeline.restore(s42Tid, resp, 'P4-1测试');
        const item = out.restored_json.recommendations[0];
        assertEq(item.recommended_value_restored, 160, '0.8 × 200 = 160');
      });
    }
  }

  return { db };
}

module.exports = { run };

