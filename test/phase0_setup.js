'use strict';
/**
 * Phase 0.2-0.5：环境修复脚本
 * - 0.2 更新提示词模板（补入新占位符）
 * - 0.3 添加针状焦约束规则
 * - 0.4 添加脱敏规则
 * - 0.4b process_metric_definitions（safe_range）
 * - 0.5 工业限值
 */
const { app } = require('electron');
const os = require('os'), path0 = require('path');
app.setPath('userData', path0.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const path = require('path');
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const info  = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head  = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');
  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const db  = require(path.join(R, 'dist/main/database')).getDatabase();
  const now  = new Date().toISOString();

  // ── Phase 0.2：更新提示词模板（补入新占位符） ──────────────────────────────
  head('0.2  更新提示词模板（补入物理约束/相似案例/驳回历史/候选空间）');
  const ADDON = '\n\n物理安全约束（强制执行，建议调整范围不得超出以下边界）：\n{{physical_constraints}}\n\n相似历史案例参考：\n{{similar_cases}}\n\n历史驳回教训（严禁重复以下已被专家否定的建议方向）：\n{{rejection_history}}\n\n候选调整值安全槽位（推荐值必须落在以下区间）：\n{{candidate_space}}\n';
  const versions = db.prepare('SELECT rowid, template_code, data_prompt FROM prompt_template_versions').all();
  let updatedTpls = 0;
  for (const v of versions) {
    if (v.data_prompt && !v.data_prompt.includes('{{physical_constraints}}')) {
      db.prepare('UPDATE prompt_template_versions SET data_prompt=?, updated_at=? WHERE rowid=?').run(v.data_prompt + ADDON, now, v.rowid);
      updatedTpls++;
    }
  }
  ok('更新 ' + updatedTpls + ' 个提示词版本，已补入 {{physical_constraints}}/{{similar_cases}}/{{rejection_history}}/{{candidate_space}}');

  // ── Phase 0.3：约束规则 ────────────────────────────────────────────────────
  head('0.3  添加针状焦约束规则');
  db.prepare("DELETE FROM constraint_rules WHERE rule_code LIKE 'NK_%'").run();
  // trigger_expression NOT NULL — 使用区间表达式格式：{code} < lower_bound OR {code} > upper_bound
  const insertRule = db.prepare(
    'INSERT INTO constraint_rules (rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression,lower_bound,upper_bound,priority_level,hit_action,rule_description,enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)'
  );
  const mkExpr = (fc, lo, hi) => fc + ' < ' + lo + ' OR ' + fc + ' > ' + hi;
  const rules = [
    // [code, name, type, scope_type, scope_code, lo, hi, priority, hit_action, desc]
    ['NK_H101T', '一号炉出口温度上下限',  'HARD', 'METRIC', 'h101_outlet_temp',      485,  515,  'high', 'BLOCK', '一号加热炉出口温度应在 485-515℃，超出将导致过裂化或中间相发育不足'],
    ['NK_H102T', '二号炉出口温度上下限',  'HARD', 'METRIC', 'h102_outlet_temp',      485,  515,  'high', 'BLOCK', '二号加热炉出口温度应在 485-515℃'],
    ['NK_DC1P',  '一号焦炭塔顶压上下限', 'HARD', 'METRIC', 'dc101_top_pressure',   0.06, 0.20, 'high', 'BLOCK', '一号焦炭塔顶压 0.06-0.20MPa'],
    ['NK_DC2P',  '二号焦炭塔顶压上下限', 'HARD', 'METRIC', 'dc102_top_pressure',   0.06, 0.20, 'high', 'BLOCK', '二号焦炭塔顶压 0.06-0.20MPa'],
    ['NK_DC3P',  '三号焦炭塔顶压上下限', 'HARD', 'METRIC', 'dc103_top_pressure',   0.06, 0.20, 'high', 'BLOCK', '三号焦炭塔顶压 0.06-0.20MPa'],
    ['NK_CALCT', '煅烧温度安全范围',      'HARD', 'METRIC', 'calcination_temp',     1200, 1400, 'high', 'BLOCK', '回转窑煅烧温度不得超过1400℃（设备耐温极限），下限1200℃'],
    ['NK_RCR',   '循环比合理范围',        'SOFT', 'METRIC', 'recycle_ratio',         0.15, 0.80, 'medium','WARN', '循环比应在0.15-0.80，过低影响中间相，过高降低产率'],
    ['NK_C101T', '分馏塔顶温度范围',      'SOFT', 'METRIC', 'c101_top_temp',         105,  150,  'medium','WARN', '焦化分馏塔顶温度105-150℃'],
    ['NK_TD',    '真密度达标线',          'SOFT', 'RESULT', 'true_density',          2.08, 2.18, 'medium','WARN', '针状焦真密度目标≥2.08 g/cm³，<2.08为不合格品'],
    ['NK_CTE',   '热膨胀系数达标线',      'SOFT', 'RESULT', 'CTE_value',              0.5,  4.0, 'medium','WARN', 'CTE≤4.0×10⁻⁶/℃，超标影响石墨电极品级'],
    ['NK_SP',    '产品硫含量上限',         'SOFT', 'RESULT', 'sulfur_content_product', 0.0,  0.8, 'medium','WARN', '产品硫含量≤0.8wt%'],
  ];
  try {
    db.transaction(rs => {
      for (const r of rs) {
        const [code, name, type, stype, scode, lo, hi, prio, action, desc] = r;
        insertRule.run(code, name, type, stype, scode, mkExpr(scode, lo, hi), lo, hi, prio, action, desc);
      }
    })(rules);
    ok('插入 ' + rules.length + ' 条约束规则（HARD ' + rules.filter(r=>r[2]==='HARD').length + ' / SOFT ' + rules.filter(r=>r[2]==='SOFT').length + '）');
  } catch(e) { process.stdout.write('  \x1b[31m✗\x1b[0m 约束规则插入失败: ' + e.message + '\n'); }

  // ── Phase 0.4：脱敏规则 ────────────────────────────────────────────────────
  head('0.4  添加脱敏规则');
  db.prepare("DELETE FROM desensitization_rules WHERE rule_code LIKE 'NK_%'").run();
  const insertDR = db.prepare(
    'INSERT INTO desensitization_rules (rule_code,target_field_code,target_field_category,alias_field_name,strategy_type,allow_external_send,strategy_config_json,enabled,created_at,updated_at,match_mode,match_sensitivity_level) VALUES (?,?,?,?,?,?,?,1,?,?,?,?)'
  );
  const desensRules = [
    ['NK_DR_D20', 'density_20',             'raw_material', '原料密度指数',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.015}), now, now, 'field_code', 'medium'],
    ['NK_DR_SC',  'sulfur_content',          'raw_material', '原料含硫指标',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.020}), now, now, 'field_code', 'medium'],
    ['NK_DR_NC',  'nitrogen_content',        'raw_material', '原料含氮指标',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.025}), now, now, 'field_code', 'medium'],
    ['NK_DR_CCR', 'carbon_residue',          'raw_material', '残炭特征值',     'buckingham_pi',            1, JSON.stringify({ref_field:'carbon_residue'}), now, now, 'field_code', 'low'],
    ['NK_DR_NI',  'metal_ni',               'raw_material', '金属含量A',     'range_clipping',           0, JSON.stringify({clip_pct:0.2}), now, now, 'field_code', 'high'],
    ['NK_DR_V',   'metal_v',                'raw_material', '金属含量B',     'range_clipping',           0, JSON.stringify({clip_pct:0.2}), now, now, 'field_code', 'high'],
    ['NK_DR_H1T', 'h101_outlet_temp',       'metric',       '炉A出口温度参数','statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.010}), now, now, 'field_code', 'low'],
    ['NK_DR_H2T', 'h102_outlet_temp',       'metric',       '炉B出口温度参数','statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.010}), now, now, 'field_code', 'low'],
    ['NK_DR_CT',  'calcination_temp',       'metric',       '煅烧工序温度参数','statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.008}), now, now, 'field_code', 'low'],
    ['NK_DR_RCR', 'recycle_ratio',          'metric',       '循环工艺参数',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.050}), now, now, 'field_code', 'medium'],
    ['NK_DR_TD',  'true_density',           'result',       '产品密实度指数', 'buckingham_pi',            1, JSON.stringify({ref_field:'true_density'}), now, now, 'field_code', 'medium'],
    ['NK_DR_CTE', 'CTE_value',              'result',       '热膨胀特性指数', 'buckingham_pi',            1, JSON.stringify({ref_field:'CTE_value'}),    now, now, 'field_code', 'medium'],
    ['NK_DR_SP',  'sulfur_content_product', 'result',       '产品含硫参数',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.030}), now, now, 'field_code', 'medium'],
    ['NK_DR_ASH', 'ash_content',            'result',       '产品灰分参数',   'statistical_perturbation', 1, JSON.stringify({epsilon_factor:0.040}), now, now, 'field_code', 'low'],
  ];
  db.transaction(rs => { for (const r of rs) insertDR.run(...r); })(desensRules);
  ok('插入 ' + desensRules.length + ' 条脱敏规则（外发 ' + desensRules.filter(r=>r[5]===1).length + ' / 屏蔽 ' + desensRules.filter(r=>r[5]===0).length + '）');

  // ── Phase 0.4b：process_metric_definitions 需要 unit_template_id FK，跳过 ──
  // getFieldSafeRange() 依次查 process_metric_definitions → raw_material_metric_definitions
  // → product_quality_metric_definitions，最后也可用 industrial_limits 作兜底。
  // 我们已在 Phase 0.5 填充 industrial_limits，物理约束注入会正常工作。
  head('0.4b 工艺参数定义（依赖 unit_template FK，跳过；industrial_limits 已提供 safe_range）');
  ok('已跳过（physical_constraints 将从 industrial_limits 获取安全范围）');
  // dummy 以保持变量引用
  const existing = new Set();
  const insertPMD = db.prepare(
    'INSERT INTO process_metric_definitions (field_code,field_name,data_type,unit,allow_external_send,is_key_metric,description,enabled,safe_range_min,safe_range_max,constraint_type,unit_type_group,standard_field_type,sensitivity_level,masking_required) VALUES (?,?,?,?,?,?,?,1,?,?,?,?,?,?,0)'
  );
  const pmdDefs = [
    ['density_20',            '20℃密度',         'float','g/cm³', 1,1,'FCC油浆20℃密度，表征芳香性', 0.96,1.08,'soft','density',     'raw_material_density','medium'],
    ['sulfur_content',        '原料硫含量',       'float','wt%',   1,1,'硫含量越低CTE越低',           0.1, 1.5, 'soft','quality',     'raw_material_sulfur', 'medium'],
    ['nitrogen_content',      '原料氮含量',       'float','wt%',   1,1,'氮含量影响取向度',             0.05,0.6, 'soft','quality',     'raw_material_nitrogen','medium'],
    ['carbon_residue',        '康氏残炭',         'float','wt%',   1,1,'残炭决定焦炭产率',             3.0, 12.0,'soft','quality',     'carbon_residue',      'low'],
    ['metal_ni',              '镍含量',           'float','ppm',   0,0,'催化剂携带金属，影响灰分',     1.0, 30.0,'soft','metals',      'metal_content',       'high'],
    ['metal_v',               '钒含量',           'float','ppm',   0,0,'钒对煅烧过程有副作用',         1.0, 50.0,'soft','metals',      'metal_content',       'high'],
    ['h101_outlet_temp',      '一号炉出口温度',   'float','℃',    1,1,'关键操作参数，决定裂化深度',   490, 510, 'hard','temperature', 'furnace_temp',        'low'],
    ['h102_outlet_temp',      '二号炉出口温度',   'float','℃',    1,1,'关键操作参数',                 490, 510, 'hard','temperature', 'furnace_temp',        'low'],
    ['dc101_top_pressure',    '一号塔顶压力',     'float','MPa',   1,1,'焦炭塔压力影响焦炭结构',      0.08,0.18,'hard','pressure',    'drum_pressure',       'low'],
    ['dc102_top_pressure',    '二号塔顶压力',     'float','MPa',   1,1,'焦炭塔操作压力',              0.08,0.18,'hard','pressure',    'drum_pressure',       'low'],
    ['dc103_top_pressure',    '三号塔顶压力',     'float','MPa',   1,1,'焦炭塔操作压力',              0.08,0.18,'hard','pressure',    'drum_pressure',       'low'],
    ['calcination_temp',      '煅烧温度',         'float','℃',    1,1,'煅烧温度决定石墨化程度',       1200,1400,'hard','temperature', 'calcination_temp',    'low'],
    ['recycle_ratio',         '循环比',           'float',null,    1,0,'循环比影响产率和中间相',       0.15,0.80,'soft','ratio',       'recycle_ratio',       'low'],
    ['c101_top_temp',         '分馏塔顶温度',     'float','℃',    1,0,'分馏塔顶部温度控制',           105, 150, 'soft','temperature', 'column_temp',         'low'],
    ['true_density',          '真密度',           'float','g/cm³', 1,1,'针状焦核心质量指标',          2.04,2.16,'soft','density',     'product_density',     'medium'],
    ['CTE_value',             '热膨胀系数',       'float','×10⁻⁶/℃',1,1,'石墨电极膨胀特性',         0.8, 4.0, 'soft','thermal',     'thermal_expansion',   'medium'],
    ['sulfur_content_product','产品硫含量',       'float','wt%',   1,0,'产品含硫量',                  0.0, 0.8, 'soft','quality',     'product_sulfur',      'medium'],
    ['ash_content',           '灰分',             'float','wt%',   1,0,'灰分含量',                    0.0, 0.3, 'soft','quality',     'ash_content',         'low'],
  ];
  ok('工艺参数定义已跳过（不需要额外插入）');

  // ── Phase 0.5：工业限值 ────────────────────────────────────────────────────
  head('0.5  添加工业限值（industrial_limits）');
  const existingIL = new Set(db.prepare('SELECT param_code FROM industrial_limits').all().map(r=>r.param_code));
  const insertIL = db.prepare('INSERT INTO industrial_limits (param_code,param_name,min_value,max_value,unit,updated_at) VALUES (?,?,?,?,?,?)');
  const limits = [
    ['density_20',            '原料20℃密度',    0.90, 1.15, 'g/cm³', now],
    ['sulfur_content',        '原料硫含量',      0.0,  3.5,  'wt%',   now],
    ['nitrogen_content',      '原料氮含量',      0.0,  1.5,  'wt%',   now],
    ['carbon_residue',        '康氏残炭',        0.0,  25.0, 'wt%',   now],
    ['metal_ni',              '镍含量',          0.0,  100,  'ppm',   now],
    ['metal_v',               '钒含量',          0.0,  200,  'ppm',   now],
    ['h101_outlet_temp',      '一号炉出口温度',  450,  540,  '℃',    now],
    ['h102_outlet_temp',      '二号炉出口温度',  450,  540,  '℃',    now],
    ['dc101_top_pressure',    '一号塔顶压力',    0.04, 0.30, 'MPa',   now],
    ['dc102_top_pressure',    '二号塔顶压力',    0.04, 0.30, 'MPa',   now],
    ['dc103_top_pressure',    '三号塔顶压力',    0.04, 0.30, 'MPa',   now],
    ['calcination_temp',      '煅烧温度',        1100, 1450, '℃',    now],
    ['recycle_ratio',         '循环比',          0.0,  1.2,  null,    now],
    ['c101_top_temp',         '分馏塔顶温度',    90,   170,  '℃',    now],
    ['true_density',          '真密度',          1.90, 2.20, 'g/cm³', now],
    ['CTE_value',             '热膨胀系数CTE',   0.3,  10.0, '×10⁻⁶/℃', now],
    ['sulfur_content_product','产品硫含量',      0.0,  3.0,  'wt%',   now],
    ['ash_content',           '灰分',            0.0,  1.0,  'wt%',   now],
  ];
  let insertedIL = 0;
  db.transaction(ls => { for (const l of ls) { if (!existingIL.has(l[0])) { insertIL.run(...l); insertedIL++; } } })(limits);
  ok('插入 ' + insertedIL + ' 条工业限值');

  // ── 验证 ──────────────────────────────────────────────────────────────────
  process.stdout.write('\n\x1b[1m─ 验证 \x1b[0m\n');
  const check = {
    constraint_rules:  db.prepare("SELECT COUNT(*) c FROM constraint_rules WHERE rule_code LIKE 'NK_%'").get().c,
    desens_rules:      db.prepare("SELECT COUNT(*) c FROM desensitization_rules WHERE rule_code LIKE 'NK_%'").get().c,
    industrial_limits: db.prepare('SELECT COUNT(*) c FROM industrial_limits').get().c,
    pmd:               db.prepare('SELECT COUNT(*) c FROM process_metric_definitions').get().c,
    prompt_versions_updated: db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE data_prompt LIKE '%{{physical_constraints}}%'").get().c,
  };
  Object.entries(check).forEach(([k,v]) => info(k + ': ' + v));
  ok('Phase 0.2-0.5 全部完成');
  db.close();
  process.exit(0);
});
