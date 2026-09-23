/**
 * L3 行业演示数据种子。
 *
 * 这些数据用于针状焦演示/培训/验收，不属于平台恒真参考数据。价格均为虚构演示口径，
 * 仅落本机库；行业包导出仍排除 econ_price_books/econ_prices。
 */
import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import { isEconomicsEnabled } from '../shared/economics-flag';

const DEMO_PACK_ID = 'builtin-needle-coke-demo';
const DEMO_BOOK_NAME = '针状焦演示账套（虚构）';
export const DEMO_PROCESS_CODE = 'needle_coke';
const DEMO_GOLDEN_TASK_CODE = 'DEMO-NC-GOLDEN-001';

const DEMO_QUANTITY_FIELDS = [
  ['rm_fcc_slurry_feed_qty', '油浆进料量', 't', 'raw_material', '演示经济数量：FCC 油浆进料总量'],
  ['rm_fuel_gas_consumption_qty', '燃料气消耗量', 'Nm3', 'raw_material', '演示经济数量：燃料气消耗总量'],
  ['util_grid_electricity_qty', '外购电用量', 'kWh', 'process', '演示经济数量：外购电用量'],
  ['util_steam_consumption_qty', '外购蒸汽消耗量', 't', 'process', '演示经济数量：外购蒸汽消耗量'],
  ['prod_needle_coke_output_qty', '针状焦产量', 't', 'product', '演示经济数量：针状焦产出量'],
  ['prod_light_hc_output_qty', '轻烃产量', 't', 'product', '演示经济数量：焦化轻烃副产量'],
] as const;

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
      seedDemoQuantityFields(database);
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
  // G1：孤儿工艺数据一致性修复——与本函数其余内容无直接关联，但 database.ts 已把
  // 本函数接进每次启动的种子链路，故复用此入口即可让清理在每次启动时幂等重跑，
  // 不需要再新增一个独立的调用点（该做法不新增 src/main/database.ts 的改动面）。
  cleanupOrphanProcessGraphData(database);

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
      // Q3（V6.0 退役）：DOE/HAZOP/MOC 演示种子已随四中心退役移除。
      seedDemoKnowledgeAndCorpus(database);
      // D2：表达式约束示例种子（跨字段比较 / 算术偏置 / 多条件 AND-OR）。
      seedExpressionRuleDemos(database);
    });
    tx();
  } catch {
    /* 演示种子失败不阻断启动 */
  }
}

/**
 * G1：孤儿工艺数据清理 + 一致性修复入口。
 *
 * 根因（docs/V6.4/解决方案.md §4②三/四）：实机存在 7 个 `process_code='alkylation'`
 * 的活跃图谱节点（node_id 前缀 `alk-*`），但 `process_defs` 里从未有 `alkylation` 这
 * 一行、`cp_graph_area_defs` 也没有它引用的 `ALK-RXN`/`ALK-FRAC`/`ALK-SEP` 三个区域。
 * 节点创建于 2026-06-17，早于库里任何一次 `INDUSTRY_PACK_IMPORTED` 审计（最早
 * 2026-06-29）——是某次早期导入/试验遗留的残留，不是本产品预期的正式工艺。
 *
 * 处置口径：由于孤儿数据没有对应的区域/工段/字段字典等配套定义，"补建 process_defs
 * 认领为正式工艺"这条路没有可信输入（认领等于伪造一套配置去凑数）；因此本函数统一走
 * "软删除"分支——只把无对应 `process_defs` 的活跃节点及其边置为 `is_active=0`，不删行
 * （保留可审计痕迹，且与 `graph-repository.softDeleteNode` 的既有软删语义一致）。
 * 开发阶段无生产数据，直接清理，不做存量兼容分支。
 *
 * 幂等：每次启动都重新查一遍活跃孤儿节点，已清理过的库本查询返回空集，函数是空操作。
 *
 * 与「新增门」的关系：本函数是"检查 + 修复"半边；另半边——阻止孤儿数据再次产生的
 * 一致性门——落在 scripts/process-data-consistency-gate.js（独立于应用启动路径的
 * 只读检查脚本，供 CI/发布前跑），选择的是 list.md 里"外键或启动期自检，二选一"
 * 中的**启动期自检**分支：本函数即自检+修复的实现体，FK 路线需要新迁移，未采用。
 */
export interface OrphanProcessGraphNode {
  node_id: string;
  process_code: string;
  node_code: string | null;
  display_name: string;
}

/**
 * G1：只读一致性检查——列出所有"活跃图谱节点引用了 `process_defs` 里不存在的 `process_code`"
 * 的行。被 `cleanupOrphanProcessGraphData`（修复半边）与
 * `scripts/process-data-consistency-gate.js`（CI/发布前只读门）共用同一条查询，
 * 避免两处各写一份 SQL 后来漂移出不一致的判定口径。
 */
export function findOrphanProcessGraphNodes(database: Database.Database): OrphanProcessGraphNode[] {
  return database.prepare(`
    SELECT node_id, process_code, node_code, display_name
    FROM cp_graph_nodes
    WHERE is_active = 1 AND process_code IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM process_defs p WHERE p.process_code = cp_graph_nodes.process_code)
    ORDER BY process_code, node_id
  `).all() as OrphanProcessGraphNode[];
}

export function cleanupOrphanProcessGraphData(database: Database.Database): {
  orphanProcessCodes: string[];
  deactivatedNodeIds: string[];
  deactivatedEdgeIds: string[];
} {
  const result = { orphanProcessCodes: [] as string[], deactivatedNodeIds: [] as string[], deactivatedEdgeIds: [] as string[] };
  try {
    const orphanNodes = findOrphanProcessGraphNodes(database);
    if (!orphanNodes.length) return result;

    result.orphanProcessCodes = [...new Set(orphanNodes.map(r => r.process_code))];

    const tx = database.transaction(() => {
      for (const processCode of result.orphanProcessCodes) {
        const nodeIds = (database.prepare(
          `SELECT node_id FROM cp_graph_nodes WHERE is_active = 1 AND process_code = ?`
        ).all(processCode) as Array<{ node_id: string }>).map(r => r.node_id);
        if (!nodeIds.length) continue;

        const placeholders = nodeIds.map(() => '?').join(',');
        const edgeIds = (database.prepare(
          `SELECT edge_id FROM cp_graph_edges WHERE is_active = 1 AND (from_node IN (${placeholders}) OR to_node IN (${placeholders}))`
        ).all(...nodeIds, ...nodeIds) as Array<{ edge_id: string }>).map(r => r.edge_id);

        if (edgeIds.length) {
          const edgePlaceholders = edgeIds.map(() => '?').join(',');
          database.prepare(
            `UPDATE cp_graph_edges SET is_active = 0, updated_at = datetime('now') WHERE edge_id IN (${edgePlaceholders})`
          ).run(...edgeIds);
          result.deactivatedEdgeIds.push(...edgeIds);
        }

        database.prepare(
          `UPDATE cp_graph_nodes SET is_active = 0, updated_at = datetime('now') WHERE is_active = 1 AND process_code = ?`
        ).run(processCode);
        result.deactivatedNodeIds.push(...nodeIds);
      }
    });
    tx();
    return result;
  } catch {
    /* 一致性修复失败不阻断启动——下次启动会重新尝试（幂等查询） */
    return result;
  }
}

/**
 * D2：表达式约束示例种子（`expression_rules`）。
 *
 * 根因：`expression_rules` 表自 v019 建表以来从未有过任何 INSERT 种子（全仓库仅
 * `expression-rule-service.ts`／`configuration-change-set-service.ts` 两处用户写入路径）；
 * 19 个随包行业包 payload 里也没有这一段。用户新建首个表达式约束前，弹窗和文档一样
 * 空，看不出这个功能"长什么样"。
 *
 * 覆盖三种形态（要求 3~5 条）：
 *   ① 跨字段比较：R1/R2（加热炉出口温度 > 分馏塔顶温度，两台炉各一条）；
 *   ② 带算术偏置：R3（压缩机出口压力 ≥ 一号焦炭塔顶压力 + 常量）；
 *   ③ 多条件 OR：R4（三台焦炭塔顶压力任一超过 0.9 MPa）。
 * 字段全部取自实机 `field_dictionary` 已有的真实 `field_code`（见 `database.ts` 的
 * `BUILTIN_NEEDLE_COKE_NODE_IDS`/`metricSeeds` 一节），不新造字段。
 *
 * `enabled=0`：示例仅供用户参考格式，不参与真实拦截，由用户看懂后自行启用。
 * `source='demo_seed'`：**仅当 `expression_rules.source` 列存在时才写入**——该列目前
 * 尚未随任何已登记迁移建出（v019 建表 DDL 没有这一列），需要协调者新增一支迁移补列
 * （见任务报告"需要新增迁移"一节）。列到位前本函数照常插入其余字段，只是暂不打
 * `source` 标记；列一旦补上，无需再改这段代码，下次启动即自动带上标记。
 */
export function seedExpressionRuleDemos(database: Database.Database): void {
  try {
    const processExists = database.prepare("SELECT 1 FROM process_defs WHERE process_code=? LIMIT 1").get(DEMO_PROCESS_CODE);
    if (!processExists) return;

    const hasSourceColumn = hasColumn(database, 'expression_rules', 'source');

    type DemoRule = { name: string; severity: 'hard' | 'soft'; expr: unknown };
    const rules: DemoRule[] = [
      {
        name: '演示·一号加热炉出口温度应高于分馏塔顶温度',
        severity: 'hard',
        expr: { t: 'bin', op: '>', l: { t: 'field', code: 'h101_outlet_temp' }, r: { t: 'field', code: 'c101_top_temp' } },
      },
      {
        name: '演示·二号加热炉出口温度应高于分馏塔顶温度',
        severity: 'soft',
        expr: { t: 'bin', op: '>', l: { t: 'field', code: 'h102_outlet_temp' }, r: { t: 'field', code: 'c101_top_temp' } },
      },
      {
        name: '演示·压缩机出口压力须比一号焦炭塔顶压力高至少 0.3 MPa',
        severity: 'hard',
        expr: {
          t: 'bin', op: '>=',
          l: { t: 'field', code: 'v101_discharge_press' },
          r: { t: 'bin', op: '+', l: { t: 'field', code: 'dc101_top_pressure' }, r: { t: 'const', v: 0.3 } },
        },
      },
      {
        name: '演示·任一焦炭塔顶压力超过 0.9 MPa 需联锁复核',
        severity: 'hard',
        expr: {
          t: 'bin', op: 'or',
          l: {
            t: 'bin', op: 'or',
            l: { t: 'bin', op: '>', l: { t: 'field', code: 'dc101_top_pressure' }, r: { t: 'const', v: 0.9 } },
            r: { t: 'bin', op: '>', l: { t: 'field', code: 'dc102_top_pressure' }, r: { t: 'const', v: 0.9 } },
          },
          r: { t: 'bin', op: '>', l: { t: 'field', code: 'dc103_top_pressure' }, r: { t: 'const', v: 0.9 } },
        },
      },
    ];

    const existing = new Set(
      (database.prepare(`SELECT name FROM expression_rules WHERE process_code = ?`).all(DEMO_PROCESS_CODE) as Array<{ name: string }>)
        .map(r => r.name),
    );

    const insertWithSource = database.prepare(
      `INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled, source) VALUES (?, ?, ?, ?, 0, ?)`,
    );
    const insertWithoutSource = database.prepare(
      `INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled) VALUES (?, ?, ?, ?, 0)`,
    );

    const tx = database.transaction(() => {
      for (const rule of rules) {
        if (existing.has(rule.name)) continue;
        const exprJson = JSON.stringify(rule.expr);
        if (hasSourceColumn) {
          insertWithSource.run(rule.name, DEMO_PROCESS_CODE, exprJson, rule.severity, 'demo_seed');
        } else {
          insertWithoutSource.run(rule.name, DEMO_PROCESS_CODE, exprJson, rule.severity);
        }
      }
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
    VALUES (?, ?, ?, 'system_demo_seed', ?, 'NC-DEMO-PLANT', 'A', '演示班组',
      '系统演示种子', 'internal', 0, 'archived', ?, ?, ?, 'review_completed', 'feedback_completed',
      1, '2026-07-04T08:00:00.000Z', 'feedback_completed', '2026-07-04T06:00:00.000Z', ?)
  `).run(
    DEMO_GOLDEN_TASK_CODE,
    '针状焦黄金批次演示任务',
    // E1/T1-8（方案 §2.9 ⑦）：经济下线时演示黄金任务不再写死价值优化类型——
    // 该类型的创建入口已随经济隐藏，留在种子里会造出一条用户永远造不出的任务。
    // 枚举定义与数据库 CHECK 约束一律不动（§2.9 ①⑨），开关翻回即恢复原类型。
    isEconomicsEnabled() ? 'profit_max' : 'current_optimization',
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
    ['util_grid_electricity_qty', '外购电用量', 18500, 'kWh'],
    ['util_steam_consumption_qty', '外购蒸汽消耗量', 36, 't'],
  ];
  const pExists = database.prepare(`
    SELECT 1 FROM task_process_metric_values
     WHERE task_id=? AND field_code=? AND data_source='demo_seed' LIMIT 1
  `);
  const pIns = database.prepare(`
    INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, setpoint_value, actual_value, average_value, unit, process_state, data_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'steady', 'demo_seed')
  `);
  for (const r of processRows) {
    if (!pExists.get(taskId, r[0])) pIns.run(taskId, stageId, unitId, r[0], r[1], r[2], r[2], r[2], r[3]);
  }

  const raw = database.prepare('SELECT id FROM task_raw_materials WHERE task_id=? AND material_batch_code=?').get(taskId, 'RM-DEMO-FCC-20260704') as { id: number } | undefined;
  const rawId = raw?.id ?? Number(database.prepare(`
    INSERT INTO task_raw_materials
      (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, raw_note)
    VALUES (?, 'fcc_slurry', '演示 FCC 油浆', 'RM-DEMO-FCC-20260704', 'DEMO-SUPPLIER', '演示原料批次', 1, '虚构演示数据')
  `).run(taskId).lastInsertRowid);
  const fuelRaw = database.prepare('SELECT id FROM task_raw_materials WHERE task_id=? AND material_batch_code=?').get(taskId, 'RM-DEMO-FUEL-GAS-20260704') as { id: number } | undefined;
  const fuelRawId = fuelRaw?.id ?? Number(database.prepare(`
    INSERT INTO task_raw_materials
      (task_id, material_type_code, material_type_name, material_batch_code, supplier_code, source_note, is_replaceable, raw_note)
    VALUES (?, 'fuel_gas', '演示燃料气', 'RM-DEMO-FUEL-GAS-20260704', 'DEMO-SUPPLIER', '演示燃料气批次', 1, '虚构演示数据')
  `).run(taskId).lastInsertRowid);
  type RRow = [number, string, string, number, string];
  const rawRows: RRow[] = [
    [rawId, 'rm_fcc_slurry_density_20', '油浆 20℃ 密度', 1.083, 'g/cm3'],
    [rawId, 'rm_fcc_slurry_feed_qty', '油浆进料量', 18000, 't'],
    [fuelRawId, 'rm_fuel_gas_heat_value', '燃料气低位热值', 38.5, 'MJ/Nm3'],
    [fuelRawId, 'rm_fuel_gas_consumption_qty', '燃料气消耗量', 460000, 'Nm3'],
  ];
  const rExists = database.prepare(`
    SELECT 1 FROM task_raw_material_metric_values
     WHERE task_id=? AND task_raw_material_id=? AND field_code=? AND data_source='demo_seed' LIMIT 1
  `);
  const rIns = database.prepare(`
    INSERT INTO task_raw_material_metric_values
      (task_id, task_raw_material_id, field_code, field_name, value_number, unit, data_source)
    VALUES (?, ?, ?, ?, ?, ?, 'demo_seed')
  `);
  for (const r of rawRows) {
    if (!rExists.get(taskId, r[0], r[1])) rIns.run(taskId, r[0], r[1], r[2], r[3], r[4]);
  }

  type QRow = [string, string, number, string];
  const productRows: QRow[] = [
    ['prod_needle_coke_true_density', '针状焦真密度', 2.13, 'g/cm3'],
    ['prod_needle_coke_cte', '针状焦 CTE', 1.08, '10^-6/K'],
    ['prod_needle_coke_sulfur', '针状焦硫含量', 0.42, '%'],
    ['prod_needle_coke_crystallite_size', '晶粒尺寸', 34.2, 'nm'],
    ['prod_needle_coke_output_qty', '针状焦产量', 17500, 't'],
    ['prod_light_hc_output_qty', '轻烃产量', 420, 't'],
  ];
  const qExists = database.prepare(`
    SELECT 1 FROM task_product_result_values
     WHERE task_id=? AND field_code=? AND data_source='demo_seed' LIMIT 1
  `);
  const qIns = database.prepare(`
    INSERT INTO task_product_result_values
      (task_id, field_code, field_name, actual_value_number, unit, grade_result, conclusion_flag, data_source)
    VALUES (?, ?, ?, ?, ?, 'A', 'pass', 'demo_seed')
  `);
  for (const r of productRows) {
    if (!qExists.get(taskId, r[0])) qIns.run(taskId, r[0], r[1], r[2], r[3]);
  }
}

function seedDemoGoldenBatch(database: Database.Database, taskId: number): void {
  database.prepare(`
    INSERT OR IGNORE INTO golden_batches (task_id, label, pinned_at, is_active)
    VALUES (?, '针状焦演示黄金批次', '2026-07-04T08:10:00.000Z', 1)
  `).run(taskId);
}

function seedDemoBatchGenealogy(database: Database.Database, taskId: number): void {
  const rows: Array<[string, string, string, string, string]> = [
    // B3：种类词汇以 batch-trace-service.BatchKind 为唯一事实源（material/production/product）。
    // 此处曾写 raw/batch，与遍历用的词汇对不上，两条边落库却永远追溯不到——不得再引入别名。
    ['material', 'RM-DEMO-FCC-20260704', 'production', 'NC-GOLDEN-BATCH-20260704', '演示原料批次进入黄金生产批次'],
    ['production', 'NC-GOLDEN-BATCH-20260704', 'product', 'PROD-DEMO-NC-20260704', '演示黄金批次产出针状焦产品批次'],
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
    ['lab', { volume_m3: 0.005, batch_size_kg: 2 }, '小试：管式炉/小批量评价'],
    ['pilot', { volume_m3: 0.5, batch_size_kg: 180 }, '中试：连续进料评价'],
    ['prod', { volume_m3: 50, batch_size_kg: 18000 }, '生产：演示装置折算口径'],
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

function seedDemoQuantityFields(database: Database.Database): void {
  const ins = database.prepare(`
    INSERT OR IGNORE INTO field_dictionary
      (field_code, field_name, unit, data_type, field_category, standard_field_type,
       sensitivity_level, masking_required, constraint_type, description, pack_id, process_code)
    VALUES (?, ?, ?, 'number', ?, 'number', 'low', 0, 'soft', ?, ?, ?)
  `);
  for (const [fieldCode, fieldName, unit, category, description] of DEMO_QUANTITY_FIELDS) {
    ins.run(fieldCode, fieldName, unit, category, description, DEMO_PACK_ID, DEMO_PROCESS_CODE);
  }
}

function seedDemoFieldLinks(database: Database.Database, withPackId: boolean): void {
  type LRow = [string, string, string];
  const rows: LRow[] = [
    ['rm_fcc_slurry_feed_qty', 'demo_fcc_slurry', 'consume'],
    ['rm_fuel_gas_consumption_qty', 'demo_fuel_gas', 'consume'],
    ['util_grid_electricity_qty', 'demo_grid_electricity', 'consume'],
    ['util_steam_consumption_qty', 'demo_steam', 'consume'],
    ['prod_needle_coke_output_qty', 'demo_needle_coke', 'output'],
    ['prod_light_hc_output_qty', 'demo_light_hc', 'output'],
  ];
  const ins = withPackId
    ? database.prepare(`
      INSERT INTO econ_field_links
        (field_code, item_code, link_role, measurement_role,
         pricing_eligibility, formula_id, pack_id)
      VALUES (?, ?, ?, 'quantity', 'direct', NULL, ?)
      ON CONFLICT(field_code) DO UPDATE SET
        item_code=excluded.item_code, link_role=excluded.link_role,
        required_for_formal_calc=0, measurement_role='quantity',
        pricing_eligibility='direct', formula_id=NULL, pack_id=excluded.pack_id
    `)
    : database.prepare(`
      INSERT INTO econ_field_links
        (field_code, item_code, link_role, measurement_role,
         pricing_eligibility, formula_id)
      VALUES (?, ?, ?, 'quantity', 'direct', NULL)
      ON CONFLICT(field_code) DO UPDATE SET
        item_code=excluded.item_code, link_role=excluded.link_role,
        required_for_formal_calc=0, measurement_role='quantity',
        pricing_eligibility='direct', formula_id=NULL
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
