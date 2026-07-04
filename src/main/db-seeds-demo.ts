/**
 * L3 行业演示数据种子。
 *
 * 这些数据用于针状焦演示/培训/验收，不属于平台恒真参考数据。价格均为虚构演示口径，
 * 仅落本机库；行业包导出仍排除 econ_price_books/econ_prices。
 */
import { createHash } from 'crypto';
import Database from 'better-sqlite3';

const DEMO_PACK_ID = 'builtin-needle-coke-demo';
const DEMO_BOOK_NAME = '针状焦演示账套（虚构）';
const DEMO_PROCESS_CODE = 'needle_coke';
const DEMO_GOLDEN_TASK_CODE = 'DEMO-NC-GOLDEN-001';

function hasColumn(database: Database.Database, table: string, column: string): boolean {
  try {
    const cols = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(c => c.name === column);
  } catch {
    return false;
  }
}

/**
 * G4：针状焦经济演示账套。
 *
 * 补齐经济中心的最小演示地基：条目、虚构价格账套、价格、字段绑定、字段经济系数。
 * 幂等原则：只补缺，不覆盖用户已编辑价格/绑定/系数；演示账套默认不激活，避免抢占用户账套。
 */
export function seedNeedleCokeEconomicDemo(database: Database.Database): void {
  try {
    const processExists = database.prepare("SELECT 1 FROM process_defs WHERE process_code='needle_coke' LIMIT 1").get();
    if (!processExists) return;

    const econItemsHasPackId = hasColumn(database, 'econ_items', 'pack_id');
    const econLinksHasPackId = hasColumn(database, 'econ_field_links', 'pack_id');

    const tx = database.transaction(() => {
      seedDemoItems(database, econItemsHasPackId);
      const bookId = ensureDemoPriceBook(database);
      seedDemoPrices(database, bookId);
      seedDemoFieldLinks(database, econLinksHasPackId);
      seedDemoFieldEconomics(database);
    });
    tx();
  } catch {
    /* 演示种子失败不阻断启动 */
  }
}

/**
 * G5：针状焦 L3 演示业务数据。
 *
 * 补齐安装态可见的放大、DOE、HAZOP/MOC、黄金批次/SOP/谱系演示行。这里只做小型演示地基，
 * 350 任务与 ML/经验全链路仍留给 G6 产品化载入。
 */
export function seedNeedleCokeOperationalDemo(database: Database.Database): void {
  try {
    const processExists = database.prepare("SELECT 1 FROM process_defs WHERE process_code=? LIMIT 1").get(DEMO_PROCESS_CODE);
    if (!processExists) return;

    const tx = database.transaction(() => {
      const taskId = ensureDemoGoldenTask(database);
      seedDemoGoldenMeasurements(database, taskId);
      seedDemoGoldenBatch(database, taskId);
      seedDemoBatchGenealogy(database, taskId);
      seedDemoSop(database, taskId);
      seedDemoScaleup(database);
      seedDemoDoe(database);
      seedDemoHazop(database);
      seedDemoMoc(database);
      seedDemoKnowledgeAndCorpus(database);
    });
    tx();
  } catch {
    /* 演示种子失败不阻断启动 */
  }
}

function seedDemoKnowledgeAndCorpus(database: Database.Database): void {
  const docs: Array<{ type: string; title: string; content: string; fields: string; citation: string }> = [
    {
      type: 'sop',
      title: '针状焦演示 SOP：加热炉出口温度调整',
      content: '演示文档。H-101 出口温度调整应以 2 ℃ 为最小步长，调整后至少观察一个稳态窗口。若 prod_needle_coke_cte 连续两批高于 1.30，应降低出口温度并复核沉降温度。',
      fields: 'h101_outlet_temp,prod_needle_coke_cte,t101_settling_temp',
      citation: '[DEMO-SOP-001]',
    },
    {
      type: 'hazop',
      title: '针状焦演示 HAZOP 摘要：燃料气压力低',
      content: '演示文档。燃料气压力低可能导致炉温波动、CTE 离散增大。保护层包括 DCS 低压报警、备用燃料切换预案和班组巡检记录。',
      fields: 'rm_fuel_gas_heat_value,h101_outlet_temp,prod_needle_coke_cte',
      citation: '[DEMO-HAZOP-001]',
    },
    {
      type: 'incident_review',
      title: '针状焦演示复盘：原料密度波动导致质量下滑',
      content: '演示文档。FCC 油浆密度升高时，应同步复核沉降温度和加热炉出口温度，避免真密度下降与硫含量波动叠加。',
      fields: 'rm_fcc_slurry_density_20,t101_settling_temp,prod_needle_coke_true_density',
      citation: '[DEMO-CASE-001]',
    },
  ];
  const docIns = database.prepare(`
    INSERT INTO local_knowledge_docs
      (doc_uuid, doc_type, title, content_full, related_device_codes, related_field_codes, vector_id, is_local_only, doc_class, citation_label, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'nc-h101,nc-t101', ?, ?, 1, 'plant_doc', ?, '2026-07-04T09:40:00.000Z', '2026-07-04T09:40:00.000Z')
  `);
  for (const d of docs) {
    const exists = database.prepare('SELECT 1 FROM local_knowledge_docs WHERE title=? LIMIT 1').get(d.title);
    if (!exists) {
      const uuid = 'demo-' + sha256(d.title).slice(0, 24);
      docIns.run(uuid, d.type, d.title, d.content, d.fields, uuid, d.citation);
    }
  }

  const corpusRows: Array<{ uuid: string; category: string; rule: string; question: string; answer: string }> = [
    {
      uuid: 'demo-corpus-needle-coke-cte',
      category: 'needle_coke_quality',
      rule: '当 CTE 偏高且加热炉出口温度高于 490 ℃ 时，优先检查出口温度设定与沉降温度联动，而不是直接放宽产品红线。',
      question: '针状焦 CTE 连续偏高时先看什么？',
      answer: '先看 H-101 出口温度和 T-101 沉降温度是否共同偏高，再结合原料密度判断是否需要调整升温曲线。',
    },
    {
      uuid: 'demo-corpus-needle-coke-feed',
      category: 'needle_coke_feedstock',
      rule: 'FCC 油浆密度升高时，真密度下降风险增大；若燃料气热值也波动，应降低调整步长并延长稳态观察。',
      question: '原料密度升高且燃料气波动时如何处理？',
      answer: '先降低单次温度调整幅度，延长稳态窗，再评估真密度和硫含量，不应一次性大幅改工况。',
    },
  ];
  const corpusIns = database.prepare(`
    INSERT INTO distillation_corpus
      (corpus_uuid, usable_for_rag, usable_for_fewshot, usable_for_sft, usable_for_dpo,
       system_prompt, desensitized_prompt, cloud_response_full, distilled_rule, rule_vector_id,
       rule_category, fewshot_question, fewshot_answer, fewshot_task_type, desens_state,
       contains_raw_check, quality_score, validated, validated_by, validated_at, task_type, call_stage, created_at)
    VALUES (?, 1, 1, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'current_optimization', 'desensitized',
      0, 0.86, 1, 'demo_seed', '2026-07-04T09:45:00.000Z', 'current_optimization', 'single', '2026-07-04T09:45:00.000Z')
  `);
  for (const c of corpusRows) {
    const exists = database.prepare('SELECT 1 FROM distillation_corpus WHERE corpus_uuid=? LIMIT 1').get(c.uuid);
    if (!exists) corpusIns.run(c.uuid, '针状焦演示反哺语料', c.question, c.answer, c.rule, c.uuid, c.category, c.question, c.answer);
  }
}

function json(v: unknown): string {
  return JSON.stringify(v);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function ensureDemoGoldenTask(database: Database.Database): number {
  const existing = database.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get(DEMO_GOLDEN_TASK_CODE) as { id: number } | undefined;
  if (existing) return existing.id;
  const result = database.prepare(`
    INSERT INTO analysis_tasks (
      task_code, task_name, task_type, task_source, linked_batch_code, plant_code, shift_code,
      operator_name, creator_name, confidentiality_level, outbound_permission, task_status,
      target_summary, constraint_summary, expert_note, review_status, feedback_status,
      is_archived, archived_at, pre_archive_status, analysis_completed_at, process_code
    )
    VALUES (?, ?, 'profit_max', 'system_demo_seed', ?, 'NC-DEMO-PLANT', 'A', '演示班组',
      '系统演示种子', 'internal', 0, 'archived', ?, ?, ?, 'review_completed', 'feedback_completed',
      1, '2026-07-04T08:00:00.000Z', 'feedback_completed', '2026-07-04T06:00:00.000Z', ?)
  `).run(
    DEMO_GOLDEN_TASK_CODE,
    '针状焦黄金批次演示任务',
    'NC-GOLDEN-BATCH-20260704',
    '演示目标：在满足 CTE/硫含量红线下最大化针状焦毛利',
    '演示约束：仅使用虚构价格和公开工程参数，不代表真实生产数据',
    '演示黄金批次，用于 SOP、谱系和经济收益矩阵演示',
    DEMO_PROCESS_CODE,
  );
  return Number(result.lastInsertRowid);
}

function seedDemoGoldenMeasurements(database: Database.Database, taskId: number): void {
  const area = database.prepare('SELECT id FROM task_device_areas WHERE task_id=? AND area_code=?').get(taskId, 'NC-DEMO-AREA') as { id: number } | undefined;
  const areaId = area?.id ?? Number(database.prepare(`
    INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note)
    VALUES (?, 'NC-DEMO-AREA', '针状焦演示装置区', 1, '温度、能耗与产品质量联动控制', '演示区')
  `).run(taskId).lastInsertRowid);

  const stage = database.prepare('SELECT id FROM task_process_stages WHERE task_id=? AND stage_code=?').get(taskId, 'NC-DEMO-COKING') as { id: number } | undefined;
  const stageId = stage?.id ?? Number(database.prepare(`
    INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note)
    VALUES (?, ?, 'NC-DEMO-COKING', '焦化与煅烧演示段', 1, '稳定生成高真密度针状焦', 'CTE 与硫含量受控', '演示阶段')
  `).run(taskId, areaId).lastInsertRowid);

  const unit = database.prepare('SELECT id FROM task_process_units WHERE task_id=? AND unit_code=?').get(taskId, 'NC-DEMO-H101') as { id: number } | undefined;
  const unitId = unit?.id ?? Number(database.prepare(`
    INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary)
    VALUES (?, ?, 'NC-DEMO-H101', '演示加热炉 H-101', 'heater', 1, 1, '出口温度与能耗控制')
  `).run(taskId, stageId).lastInsertRowid);

  type PRow = [string, string, number, string];
  const processRows: PRow[] = [
    ['h101_outlet_temp', 'H-101 出口温度', 486, '℃'],
    ['t101_settling_temp', 'T-101 沉降温度', 428, '℃'],
  ];
  const pIns = database.prepare(`
    INSERT OR IGNORE INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, setpoint_value, actual_value, average_value, unit, process_state, data_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'steady', 'demo_seed')
  `);
  for (const r of processRows) pIns.run(taskId, stageId, unitId, r[0], r[1], r[2], r[2], r[2], r[3]);

  const raw = database.prepare('SELECT id FROM task_raw_materials WHERE task_id=? AND material_batch_code=?').get(taskId, 'RM-DEMO-FCC-20260704') as { id: number } | undefined;
  const rawId = raw?.id ?? Number(database.prepare(`
    INSERT INTO task_raw_materials
      (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, raw_note)
    VALUES (?, 'fcc_slurry', '演示 FCC 油浆', 'RM-DEMO-FCC-20260704', 'DEMO-SUPPLIER', '演示原料批次', 1, '虚构演示数据')
  `).run(taskId).lastInsertRowid);
  type RRow = [string, string, number, string];
  const rawRows: RRow[] = [
    ['rm_fcc_slurry_density_20', '油浆 20℃ 密度', 1.083, 'g/cm3'],
    ['rm_fuel_gas_heat_value', '燃料气低位热值', 38.5, 'MJ/Nm3'],
  ];
  const rIns = database.prepare(`
    INSERT OR IGNORE INTO task_raw_material_metric_values
      (task_id, task_raw_material_id, field_code, field_name, value_number, unit, data_source)
    VALUES (?, ?, ?, ?, ?, ?, 'demo_seed')
  `);
  for (const r of rawRows) rIns.run(taskId, rawId, r[0], r[1], r[2], r[3]);

  type QRow = [string, string, number, string];
  const productRows: QRow[] = [
    ['prod_needle_coke_true_density', '针状焦真密度', 2.13, 'g/cm3'],
    ['prod_needle_coke_cte', '针状焦 CTE', 1.08, '10^-6/K'],
    ['prod_needle_coke_sulfur', '针状焦硫含量', 0.42, '%'],
    ['prod_needle_coke_crystallite_size', '晶粒尺寸', 34.2, 'nm'],
  ];
  const qIns = database.prepare(`
    INSERT OR IGNORE INTO task_product_result_values
      (task_id, field_code, field_name, actual_value_number, unit, grade_result, conclusion_flag, data_source)
    VALUES (?, ?, ?, ?, ?, 'A', 'pass', 'demo_seed')
  `);
  for (const r of productRows) qIns.run(taskId, r[0], r[1], r[2], r[3]);
}

function seedDemoGoldenBatch(database: Database.Database, taskId: number): void {
  database.prepare(`
    INSERT OR IGNORE INTO golden_batches (task_id, label, pinned_at, is_active)
    VALUES (?, '针状焦演示黄金批次', '2026-07-04T08:10:00.000Z', 1)
  `).run(taskId);
}

function seedDemoBatchGenealogy(database: Database.Database, taskId: number): void {
  const rows: Array<[string, string, string, string, string]> = [
    ['raw', 'RM-DEMO-FCC-20260704', 'batch', 'NC-GOLDEN-BATCH-20260704', '演示原料批次进入黄金生产批次'],
    ['batch', 'NC-GOLDEN-BATCH-20260704', 'product', 'PROD-DEMO-NC-20260704', '演示黄金批次产出针状焦产品批次'],
  ];
  const ins = database.prepare(`
    INSERT OR IGNORE INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, task_id, source, note)
    VALUES (?, ?, ?, ?, ?, 'demo_seed', ?)
  `);
  for (const r of rows) ins.run(r[0], r[1], r[2], r[3], taskId, r[4]);
}

function seedDemoSop(database: Database.Database, taskId: number): void {
  const existing = database.prepare('SELECT id FROM sop_documents WHERE title=?').get('针状焦黄金批次演示 SOP') as { id: number } | undefined;
  if (existing) return;
  const content = {
    source: { golden_task_id: taskId, task_code: DEMO_GOLDEN_TASK_CODE, batch_code: 'NC-GOLDEN-BATCH-20260704' },
    sections: [
      {
        heading: '焦化与煅烧关键控制',
        param_rows: [
          { field_code: 'h101_outlet_temp', field_name: 'H-101 出口温度', target_value: 486, unit: '℃', safe_range: { min: 470, max: 500 }, industrial_limit: { min: 430, max: 520 }, actions: [{ rule_name: '加热炉出口温度上限', hit_action: 'warn' }] },
          { field_code: 'prod_needle_coke_cte', field_name: '针状焦 CTE', target_value: 1.08, unit: '10^-6/K', safe_range: { min: 0.8, max: 1.3 }, industrial_limit: { min: 0.5, max: 1.8 }, actions: [{ rule_name: 'CTE 产品红线', hit_action: 'block' }] },
        ],
        free_text: '演示 SOP：签发前须由工艺负责人复核，数值为虚构演示口径。',
      },
    ],
    footer: '演示 SOP 仅用于本机培训和验收，不代表真实装置操作规程。',
  };
  database.prepare(`
    INSERT INTO sop_documents (title, process_code, golden_task_id, content_json, version, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 'draft', '2026-07-04T08:20:00.000Z', '2026-07-04T08:20:00.000Z')
  `).run('针状焦黄金批次演示 SOP', DEMO_PROCESS_CODE, taskId, json(content));
}

function seedDemoScaleup(database: Database.Database): void {
  let project = database.prepare('SELECT id FROM scaleup_projects WHERE name=?').get('针状焦三级放大演示项目') as { id: number } | undefined;
  if (!project) {
    const result = database.prepare(`
      INSERT INTO scaleup_projects (name, description, status, created_at)
      VALUES (?, '演示数据：小试/中试/生产三级档案与一次放大运行点', 'active', '2026-07-04T08:30:00.000Z')
    `).run('针状焦三级放大演示项目');
    project = { id: Number(result.lastInsertRowid) };
  }
  const levels: Array<[string, unknown, string]> = [
    ['lab', { reactor_volume_l: 5, batch_kg: 2, heat_flux_kw_m2: 18, residence_h: 4 }, '小试：管式炉/小批量评价'],
    ['pilot', { reactor_volume_l: 500, batch_kg: 180, heat_flux_kw_m2: 16, residence_h: 5 }, '中试：连续进料评价'],
    ['prod', { reactor_volume_l: 50000, batch_kg: 18000, heat_flux_kw_m2: 14, residence_h: 6 }, '生产：演示装置折算口径'],
  ];
  const levelIns = database.prepare(`
    INSERT OR IGNORE INTO scaleup_levels (project_id, level, process_code, scale_basis_json, dataset_note)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const r of levels) levelIns.run(project.id, r[0], DEMO_PROCESS_CODE, json(r[1]), r[2]);

  const existingRun = database.prepare('SELECT 1 FROM scaleup_runs WHERE project_id=? AND from_level=? AND to_level=? LIMIT 1')
    .get(project.id, 'pilot', 'prod');
  if (!existingRun) {
    const hasOperatingPoint = hasColumn(database, 'scaleup_runs', 'operating_point_json');
    const cols = hasOperatingPoint
      ? '(project_id, from_level, to_level, scale_ratio, predict_json, risk_json, econ_json, ood, operating_point_json, created_at)'
      : '(project_id, from_level, to_level, scale_ratio, predict_json, risk_json, econ_json, ood, created_at)';
    const vals = hasOperatingPoint ? 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)' : 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
    const stmt = database.prepare(`INSERT INTO scaleup_runs ${cols} ${vals}`);
    const args = [
      project.id, 'pilot', 'prod', 100,
      json({ prod_needle_coke_true_density: { mean: 2.12, ci_low: 2.08, ci_high: 2.16 }, prod_needle_coke_cte: { mean: 1.12, ci_low: 0.98, ci_high: 1.28 } }),
      json({ overall: 'yellow', ood: false, expected_loss_cny: 18000, notes: ['演示风险：放大倍数高，建议关注传热裕度'] }),
      json({ gross_margin_delta_cny: 260000, roi: 0.18, note: '演示经济性，价格为虚构口径' }),
      0,
    ];
    if (hasOperatingPoint) args.push(json({ h101_outlet_temp: 486, t101_settling_temp: 428 }));
    args.push('2026-07-04T08:35:00.000Z');
    stmt.run(...args);
  }
}

function seedDemoDoe(database: Database.Database): void {
  let campaign = database.prepare('SELECT id FROM doe_campaigns WHERE name=?').get('针状焦 CTE 降低演示 DOE') as { id: number } | undefined;
  if (!campaign) {
    const result = database.prepare(`
      INSERT INTO doe_campaigns (name, process_code, objective, sense, status, note, created_at)
      VALUES (?, ?, 'prod_needle_coke_cte', 'minimize', 'active', '演示战役：两轮已回录，用于收敛曲线展示', '2026-07-04T08:40:00.000Z')
    `).run('针状焦 CTE 降低演示 DOE', DEMO_PROCESS_CODE);
    campaign = { id: Number(result.lastInsertRowid) };
  }
  const count = database.prepare('SELECT COUNT(*) AS n FROM doe_runs WHERE campaign_id=?').get(campaign.id) as { n: number };
  if (count.n > 0) return;
  const ins = database.prepare(`
    INSERT INTO doe_runs (campaign_id, round_no, suggested_json, acquisition, status, result_json, result_note, created_at, done_at)
    VALUES (?, ?, ?, ?, 'done', ?, ?, ?, ?)
  `);
  ins.run(campaign.id, 1, json({ h101_outlet_temp: 480, t101_settling_temp: 420 }), 'demo_lhs', json({ prod_needle_coke_cte: 1.22, prod_needle_coke_true_density: 2.08 }), '第 1 轮演示回录', '2026-07-04T08:42:00.000Z', '2026-07-04T09:42:00.000Z');
  ins.run(campaign.id, 2, json({ h101_outlet_temp: 486, t101_settling_temp: 428 }), 'demo_ei', json({ prod_needle_coke_cte: 1.08, prod_needle_coke_true_density: 2.13 }), '第 2 轮演示回录，目标改善', '2026-07-04T10:00:00.000Z', '2026-07-04T11:00:00.000Z');
}

function seedDemoHazop(database: Database.Database): void {
  let study = database.prepare('SELECT id FROM hazop_studies WHERE title=?').get('针状焦加热炉演示 HAZOP 底稿') as { id: number } | undefined;
  if (!study) {
    const result = database.prepare(`
      INSERT INTO hazop_studies (title, process_code, area_code, status, created_at)
      VALUES (?, ?, 'NC-DEMO-AREA', 'reviewing', '2026-07-04T08:50:00.000Z')
    `).run('针状焦加热炉演示 HAZOP 底稿', DEMO_PROCESS_CODE);
    study = { id: Number(result.lastInsertRowid) };
  }
  const count = database.prepare('SELECT COUNT(*) AS n FROM hazop_rows WHERE study_id=?').get(study.id) as { n: number };
  if (count.n > 0) return;
  const ins = database.prepare(`
    INSERT INTO hazop_rows
      (study_id, node_code, parameter, guideword, deviation, causes, consequences, safeguards, recommendation, risk_rank, ai_prefilled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-07-04T09:00:00.000Z')
  `);
  ins.run(study.id, 'nc-h101', '出口温度', '高', '出口温度高于控制上限', '燃料气阀门开度偏大；负荷切换滞后', '产品 CTE 上升，炉管结焦风险增加', 'DCS 高温报警；炉管壁温监测', '复核燃料气联锁与升温速率限制', 'medium', 0);
  ins.run(study.id, 'nc-h101', '燃料气压力', '低', '燃料气压力低', '燃料气管网波动；调压阀卡涩', '炉温波动导致批次质量离散', '燃料气低压报警；备用燃料切换预案', '补充低压联锁演练记录', 'low', 1);
  ins.run(study.id, 'nc-t101', '沉降温度', '低', '沉降温度低于工艺窗口', '换热不足；进料性质波动', '中间相形成不充分，真密度下降', '温度趋势监控；采样复核', '将沉降温度纳入班组巡检清单', 'medium', 0);
}

function seedDemoMoc(database: Database.Database): void {
  const existing = database.prepare('SELECT id FROM moc_requests WHERE title=?').get('针状焦加热炉燃料气控制演示 MOC') as { id: number } | undefined;
  if (existing) return;
  const beforePayload = {
    process_code: DEMO_PROCESS_CODE,
    nodes: [{ node_code: 'nc-h101', node_name: 'H-101 加热炉', design_temp_c: 500 }],
    edges: [{ fromCode: 'nc-h101', toCode: 'nc-t101', medium: 'hot oil' }],
    metrics: { 'nc-h101': ['h101_outlet_temp'] },
  };
  const afterPayload = {
    process_code: DEMO_PROCESS_CODE,
    nodes: [{ node_code: 'nc-h101', node_name: 'H-101 加热炉', design_temp_c: 515 }],
    edges: [{ fromCode: 'nc-h101', toCode: 'nc-t101', medium: 'hot oil' }],
    metrics: { 'nc-h101': ['h101_outlet_temp', 'rm_fuel_gas_heat_value'] },
  };
  const beforeText = json(beforePayload);
  const afterText = json(afterPayload);
  const beforeId = Number(database.prepare(`
    INSERT INTO graph_snapshots (process_code, snapshot_json, sha256, reason, created_at)
    VALUES (?, ?, ?, 'demo_moc_before', '2026-07-04T09:10:00.000Z')
  `).run(DEMO_PROCESS_CODE, beforeText, sha256(beforeText)).lastInsertRowid);
  const afterId = Number(database.prepare(`
    INSERT INTO graph_snapshots (process_code, snapshot_json, sha256, reason, created_at)
    VALUES (?, ?, ?, 'demo_moc_after', '2026-07-04T09:20:00.000Z')
  `).run(DEMO_PROCESS_CODE, afterText, sha256(afterText)).lastInsertRowid);
  database.prepare(`
    INSERT INTO moc_requests
      (title, process_code, requester, reason, before_snapshot_id, after_snapshot_id,
       diff_json, rule_check_json, econ_impact_json, status, approver, approved_at, approve_note, created_at)
    VALUES (?, ?, '系统演示种子', ?, ?, ?, ?, ?, ?, 'implemented', 'demo-admin', '2026-07-04T09:30:00.000Z', ?, '2026-07-04T09:05:00.000Z')
  `).run(
    '针状焦加热炉燃料气控制演示 MOC',
    DEMO_PROCESS_CODE,
    '演示变更：调整燃料气热值监控点并复核加热炉出口温度风险',
    beforeId,
    afterId,
    json({ nodes: [{ node_code: 'nc-h101', status: 'changed', changed: ['design_temp_c', 'metrics'] }], edges: [] }),
    json({ hits: [{ level: 'yellow', detail: '出口温度硬限位需复核' }], red: 0, yellow: 1 }),
    json({ gross_margin_delta_cny: 12000, note: '演示经济影响，价格为虚构口径' }),
    '演示单据已走完 assessed→approved→implemented 状态机口径',
  );
}

function seedDemoItems(database: Database.Database, withPackId: boolean): void {
  type IRow = [string, string, string, string, string];
  const rows: IRow[] = [
    ['demo_fcc_slurry', 'raw', '演示 FCC 油浆', 't', '演示数据：针状焦主原料，价格为虚构口径'],
    ['demo_fuel_gas', 'energy', '演示燃料气', 'Nm3', '演示数据：加热炉燃料气，价格为虚构口径'],
    ['demo_grid_electricity', 'energy', '演示外购电', 'kWh', '演示数据：外购电，价格为虚构口径'],
    ['demo_steam', 'energy', '演示外购蒸汽', 't', '演示数据：外购蒸汽，价格为虚构口径'],
    ['demo_needle_coke', 'product', '演示煅烧针状焦', 't', '演示数据：主产品，价格为虚构口径'],
    ['demo_light_hc', 'product', '演示焦化轻烃', 't', '演示数据：副产品，价格为虚构口径'],
  ];
  const ins = withPackId
    ? database.prepare(`
      INSERT OR IGNORE INTO econ_items (item_code, item_type, name, default_unit, note, pack_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    : database.prepare(`
      INSERT OR IGNORE INTO econ_items (item_code, item_type, name, default_unit, note)
      VALUES (?, ?, ?, ?, ?)
    `);
  for (const r of rows) {
    if (withPackId) ins.run(...r, DEMO_PACK_ID);
    else ins.run(...r);
  }
}

function ensureDemoPriceBook(database: Database.Database): number {
  const existing = database.prepare('SELECT id FROM econ_price_books WHERE name = ? ORDER BY id LIMIT 1')
    .get(DEMO_BOOK_NAME) as { id: number } | undefined;
  if (existing) return existing.id;

  const result = database.prepare(`
    INSERT INTO econ_price_books (name, currency, is_active, effective_from, note)
    VALUES (?, 'CNY', ?, '2026-07-04', ?)
  `).run(
    DEMO_BOOK_NAME,
    0,
    '演示数据：所有单价均为虚构，仅用于功能演示和本地培训，不代表真实市场或企业价格',
  );
  return Number(result.lastInsertRowid);
}

function seedDemoPrices(database: Database.Database, bookId: number): void {
  type PRow = [string, number, string];
  const rows: PRow[] = [
    ['demo_fcc_slurry', 3200, 't'],
    ['demo_fuel_gas', 2.6, 'Nm3'],
    ['demo_grid_electricity', 0.72, 'kWh'],
    ['demo_steam', 220, 't'],
    ['demo_needle_coke', 11800, 't'],
    ['demo_light_hc', 5200, 't'],
  ];
  const ins = database.prepare(`
    INSERT OR IGNORE INTO econ_prices (book_id, item_code, unit_price, unit)
    VALUES (?, ?, ?, ?)
  `);
  for (const r of rows) ins.run(bookId, r[0], r[1], r[2]);
}

function seedDemoFieldLinks(database: Database.Database, withPackId: boolean): void {
  type LRow = [string, string, string];
  const rows: LRow[] = [
    ['rm_fcc_slurry_density_20', 'demo_fcc_slurry', 'consume'],
    ['rm_fuel_gas_heat_value', 'demo_fuel_gas', 'consume'],
    ['h101_outlet_temp', 'demo_grid_electricity', 'consume'],
    ['t101_settling_temp', 'demo_steam', 'consume'],
    ['prod_needle_coke_true_density', 'demo_needle_coke', 'output'],
    ['prod_light_hc_density_20', 'demo_light_hc', 'output'],
  ];
  const ins = withPackId
    ? database.prepare(`
      INSERT OR IGNORE INTO econ_field_links (field_code, item_code, link_role, pack_id)
      VALUES (?, ?, ?, ?)
    `)
    : database.prepare(`
      INSERT OR IGNORE INTO econ_field_links (field_code, item_code, link_role)
      VALUES (?, ?, ?)
    `);
  for (const r of rows) {
    if (withPackId) ins.run(r[0], r[1], r[2], DEMO_PACK_ID);
    else ins.run(r[0], r[1], r[2]);
  }
}

function seedDemoFieldEconomics(database: Database.Database): void {
  type ERow = [string, number, string];
  const rows: ERow[] = [
    ['rm_fcc_slurry_density_20', -26000, '演示边际系数：油浆密度升高带来的原料适配成本变化，仅作演示'],
    ['rm_fuel_gas_heat_value', 950, '演示边际系数：燃料气热值提升带来的燃料经济性改善，仅作演示'],
    ['h101_outlet_temp', -120, '演示边际系数：加热炉出口温度每升高 1℃ 的能耗成本变化，仅作演示'],
    ['t101_settling_temp', -80, '演示边际系数：沉降温度每升高 1℃ 的公用工程成本变化，仅作演示'],
    ['prod_needle_coke_true_density', 180000, '演示边际系数：真密度提升带来的质量溢价，仅作演示'],
    ['prod_needle_coke_cte', -85000, '演示边际系数：CTE 升高导致产品折价，仅作演示'],
    ['prod_needle_coke_sulfur', -42000, '演示边际系数：硫含量升高导致产品折价，仅作演示'],
    ['prod_needle_coke_crystallite_size', 1800, '演示边际系数：晶粒尺寸提升带来的质量溢价，仅作演示'],
  ];
  const ins = database.prepare(`
    INSERT OR IGNORE INTO field_economics (field_code, coeff_type, value, currency, note)
    VALUES (?, 'per_unit_change', ?, 'CNY', ?)
  `);
  for (const r of rows) ins.run(r[0], r[1], r[2]);
}
