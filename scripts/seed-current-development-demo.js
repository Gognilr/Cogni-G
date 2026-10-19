'use strict';

/**
 * V6.4 local development demo extension.
 *
 * This script deliberately targets the normal Electron development database,
 * not a temporary test database.  Every row written here is marked with a
 * stable demo key or a demo source marker so the operation can be replayed.
 * It does not claim that the generated ML model is production evidence.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const USER_DATA = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'chemical-process-decision-client');
const DB_PATH = path.join(USER_DATA, 'chemical-decision.db');
const PROCESS_CODE = 'needle_coke';
const DEMO_HISTORIAN_PACK_ID = 'development-current-demo-v1';
const DEMO_SOURCE = 'system_demo_seed';
const DEMO_USER_NAME = 'admin';
const DEMO_USER_DISPLAY = '系统管理员';
const DEMO_PASSWORD = 'Admin@123456';
const DEMO_TIME = '2026-06-20T08:00:00.000Z';

function dist(...parts) {
  return path.join(ROOT, 'dist', ...parts);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function getAdmin(db) {
  const row = db.prepare('SELECT id, username, display_name, password_hash FROM users WHERE username=?').get(DEMO_USER_NAME);
  if (!row) throw new Error('development demo admin is missing; run scripts/init-and-seed.js first');
  return { userId: Number(row.id), username: row.username, name: row.display_name || DEMO_USER_DISPLAY, role: 'admin', passwordHash: row.password_hash };
}

function ensureUser(db, username, displayName, passwordHash) {
  let row = db.prepare('SELECT id, password_hash FROM users WHERE username=?').get(username);
  if (!row) {
    const inserted = db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
      VALUES (?, ?, ?, 'admin', 1, ?)
    `).run(username, displayName, passwordHash, DEMO_TIME);
    row = { id: Number(inserted.lastInsertRowid), password_hash: passwordHash };
  } else {
    db.prepare("UPDATE users SET display_name=?, role='admin', is_active=1 WHERE id=?").run(displayName, row.id);
  }
  return Number(row.id);
}

function repairSmallDemo(db, taskId) {
  db.transaction(() => {
    // The earlier init-and-seed pass could clear the parent task while leaving
    // demo children behind. Repair only orphaned/demo-owned references.
    // golden_batches has a unique task_id constraint; if the target task
    // already has a row, discard the orphan instead of moving it into a
    // conflicting key.
    db.prepare(`
      DELETE FROM golden_batches
       WHERE task_id NOT IN (SELECT id FROM analysis_tasks)
         AND EXISTS (SELECT 1 FROM golden_batches WHERE task_id=?)
    `).run(taskId);
    db.prepare(`
      UPDATE golden_batches SET task_id=?
       WHERE task_id NOT IN (SELECT id FROM analysis_tasks)
    `).run(taskId);
    db.prepare(`
      DELETE FROM golden_batches
       WHERE task_id=? AND id NOT IN (
         SELECT MIN(id) FROM golden_batches WHERE task_id=?
       )
    `).run(taskId, taskId);
    db.prepare(`
      UPDATE sop_documents SET golden_task_id=?
       WHERE process_code=? AND title LIKE '%SOP%'
         AND (golden_task_id IS NULL OR golden_task_id NOT IN (SELECT id FROM analysis_tasks))
    `).run(taskId, PROCESS_CODE);
    db.prepare(`
      UPDATE batch_genealogy SET task_id=?
       WHERE source='demo_seed'
         AND parent_code IN ('RM-DEMO-FCC-20260704','NC-GOLDEN-BATCH-20260704')
         AND child_code IN ('NC-GOLDEN-BATCH-20260704','PROD-DEMO-NC-20260704')
         AND (task_id IS NULL OR task_id NOT IN (SELECT id FROM analysis_tasks))
    `).run(taskId);

    // These three tables have no natural unique constraint in the legacy
    // schema. Keep one demo row per task/field and never touch non-demo rows.
    db.prepare(`
      DELETE FROM task_process_metric_values
       WHERE task_id=? AND data_source='demo_seed' AND id NOT IN (
         SELECT MIN(id) FROM task_process_metric_values
          WHERE task_id=? AND data_source='demo_seed' GROUP BY field_code
       )
    `).run(taskId, taskId);
    db.prepare(`
      DELETE FROM task_raw_material_metric_values
       WHERE task_id=? AND data_source='demo_seed' AND id NOT IN (
         SELECT MIN(id) FROM task_raw_material_metric_values
          WHERE task_id=? AND data_source='demo_seed' GROUP BY task_raw_material_id, field_code
       )
    `).run(taskId, taskId);
    db.prepare(`
      DELETE FROM task_product_result_values
       WHERE task_id=? AND data_source='demo_seed' AND id NOT IN (
         SELECT MIN(id) FROM task_product_result_values
          WHERE task_id=? AND data_source='demo_seed' GROUP BY field_code
       )
    `).run(taskId, taskId);
  })();
}

function seedPlantCalendar(db) {
  db.prepare(`
    INSERT INTO plant_calendars
      (id, process_code, name, production_day_start, timezone, shift_pattern_json,
       maintenance_windows_json, cycle_basis, effective_from, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      process_code=excluded.process_code, name=excluded.name,
      production_day_start=excluded.production_day_start, timezone=excluded.timezone,
      shift_pattern_json=excluded.shift_pattern_json,
      maintenance_windows_json=excluded.maintenance_windows_json,
      cycle_basis=excluded.cycle_basis, effective_from=excluded.effective_from,
      status='active', updated_at=excluded.updated_at
  `).run(
    'demo-nc-calendar', PROCESS_CODE, '针状焦演示装置日历', '08:00', 'Asia/Shanghai',
    JSON.stringify([{ name: '白班', start: '08:00', end: '20:00' }, { name: '夜班', start: '20:00', end: '08:00' }]),
    JSON.stringify([]), 'production_day', '2026-01-01', DEMO_TIME, nowIso(),
  );
}

function seedEconomicPack(db, admin) {
  const packId = 'demo-nc-complete-econ';
  const fields = [
    {
      code: 'demo_feed_mass_t', name: '演示原料投料量', category: 'raw_material', unit: 't',
      standard: 'mass', kind: 'MASS', phase: 'LIQUID', role: 'DV', item: 'demo_feed_mass', itemType: 'raw', itemName: '演示原料投料量', price: 1260,
    },
    {
      code: 'demo_product_mass_t', name: '演示针状焦产量', category: 'product', unit: 't',
      standard: 'mass', kind: 'MASS', phase: 'SOLID', role: 'QV', item: 'demo_product_mass', itemType: 'product', itemName: '演示针状焦产量', price: 4980,
    },
  ];
  const upsertField = db.prepare(`
    INSERT INTO field_dictionary
      (field_code, field_name, unit, data_type, field_category, standard_field_type,
       description, process_code, can_econ_input, quantity_kind, canonical_unit,
       value_semantics, decision_role, phase, mapping_status, mapping_confidence, pack_id)
    VALUES (?, ?, ?, 'number', ?, ?, ?, ?, 1, ?, ?, 'INSTANT', ?, ?, 'APPROVED', 1, ?)
    ON CONFLICT(field_code) DO UPDATE SET
      field_name=excluded.field_name, unit=excluded.unit, field_category=excluded.field_category,
      standard_field_type=excluded.standard_field_type, description=excluded.description,
      process_code=excluded.process_code, can_econ_input=1, quantity_kind=excluded.quantity_kind,
      canonical_unit=excluded.canonical_unit, value_semantics=excluded.value_semantics,
      decision_role=excluded.decision_role, phase=excluded.phase,
      mapping_status='APPROVED', mapping_confidence=1, pack_id=excluded.pack_id,
      updated_at=datetime('now')
  `);
  const upsertItem = db.prepare(`
    INSERT INTO econ_items (item_code, item_type, name, default_unit, note, updated_at, pack_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_code) DO UPDATE SET
      item_type=excluded.item_type, name=excluded.name, default_unit=excluded.default_unit,
      note=excluded.note, updated_at=excluded.updated_at, pack_id=excluded.pack_id
  `);
  const book = db.prepare('SELECT id FROM econ_price_books WHERE name=?').get('针状焦完整经济演示账套');
  const bookId = book
    ? Number(book.id)
    : Number(db.prepare(`
        INSERT INTO econ_price_books (name, currency, is_active, effective_from, note, updated_at)
        VALUES (?, 'CNY', 1, '2026-01-01', ?, ?)
      `).run('针状焦完整经济演示账套', '演示价格，仅用于本机功能验收，不代表真实市场价格', nowIso()).lastInsertRowid);
  db.prepare('UPDATE econ_price_books SET is_active=1, updated_at=? WHERE id=?').run(nowIso(), bookId);

  const upsertLink = db.prepare(`
    INSERT INTO econ_field_links
      (field_code, item_code, link_role, updated_at, pack_id, required_for_formal_calc,
       measurement_role, pricing_eligibility, formula_id)
    VALUES (?, ?, ?, ?, ?, 1, 'measured_quantity', 'direct', NULL)
    ON CONFLICT(field_code) DO UPDATE SET
      item_code=excluded.item_code, link_role=excluded.link_role, updated_at=excluded.updated_at,
      pack_id=excluded.pack_id, required_for_formal_calc=1,
      measurement_role='measured_quantity', pricing_eligibility='direct', formula_id=NULL
  `);
  const upsertPrice = db.prepare(`
    INSERT INTO econ_prices (book_id, item_code, unit_price, unit)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(book_id, item_code) DO UPDATE SET unit_price=excluded.unit_price, unit=excluded.unit
  `);
  for (const field of fields) {
    upsertField.run(
      field.code, field.name, field.unit, field.category, field.standard,
      '演示经济链路数量字段；仅用于 DEVELOPMENT 模式的 What-if 与正式快照验收',
      PROCESS_CODE, field.kind, field.unit, field.role, field.phase, packId,
    );
    upsertItem.run(field.item, field.itemType, field.itemName, field.unit, 'DEVELOPMENT demo quantity', nowIso(), packId);
    upsertLink.run(field.code, field.item, field.category === 'product' ? 'output' : 'consume', nowIso(), packId);
    upsertPrice.run(bookId, field.item, field.price, field.unit);
  }
  db.prepare(`
    INSERT INTO field_economics (field_code, coeff_type, value, currency, note, updated_at)
    VALUES ('demo_feed_mass_t', 'per_unit_change', -1260, 'CNY', ?, ?)
    ON CONFLICT(field_code) DO UPDATE SET
      coeff_type=excluded.coeff_type, value=excluded.value, currency=excluded.currency,
      note=excluded.note, updated_at=excluded.updated_at
  `).run('DEVELOPMENT demo: 投料量减少一吨对应的原料成本变化；仅用于本机 What-if 验收', nowIso());
  // Make the custom quantity input visible in the real graph-driven context
  // builder. This is what lets What-if distinguish an applied override from a
  // merely accepted-but-ignored field while keeping the economics contract
  // backed by the same field_dictionary/econ_field_links rows above.
  const graphMetric = db.prepare(
    "SELECT id FROM cp_graph_node_metrics WHERE node_id='nc-f01' AND field_code='demo_feed_mass_t' LIMIT 1",
  ).get();
  if (!graphMetric) {
    const nextOrder = db.prepare("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM cp_graph_node_metrics WHERE node_id='nc-f01'").get().n;
    db.prepare(`
      INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send, created_at)
      VALUES ('nc-f01', 'demo_feed_mass_t', ?, 1, ?)
    `).run(nextOrder, nowIso());
  }

  const taskCode = 'DEMO-NC-ECON-WHATIF-001';
  let task = db.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get(taskCode);
  if (!task) {
    const inserted = db.prepare(`
      INSERT INTO analysis_tasks
        (task_code, task_name, task_type, task_source, confidentiality_level, target_summary,
         creator_name, creator_user_id, task_status, outbound_permission, created_at, updated_at,
         process_code, runtime_mode)
      VALUES (?, ?, 'current_optimization', 'manual_create', 'normal', ?, ?, ?, 'draft', 0, ?, ?, ?, 'DEVELOPMENT')
    `).run(
      taskCode, '针状焦完整经济 What-if 演示任务',
      '演示原料投料量与成品产量的本地经济核算及 What-if 复算', admin.name, admin.userId, DEMO_TIME, nowIso(), PROCESS_CODE,
    );
    task = { id: Number(inserted.lastInsertRowid) };
  } else {
    db.prepare('UPDATE analysis_tasks SET process_code=?, runtime_mode=\'DEVELOPMENT\', updated_at=? WHERE id=?').run(PROCESS_CODE, nowIso(), task.id);
  }
  const taskId = Number(task.id);
  let raw = db.prepare('SELECT id FROM task_raw_materials WHERE task_id=? AND material_batch_code=?').get(taskId, 'DEMO-ECON-RAW-001');
  if (!raw) {
    raw = { id: Number(db.prepare(`
      INSERT INTO task_raw_materials
        (task_id, material_type_code, material_type_name, material_batch_code, source_note, is_replaceable, raw_note)
      VALUES (?, 'demo_feed', '演示原料', 'DEMO-ECON-RAW-001', 'system_demo_seed', 1, 'DEVELOPMENT only')
    `).run(taskId).lastInsertRowid) };
  }
  const rawMetric = db.prepare('SELECT id FROM task_raw_material_metric_values WHERE task_id=? AND task_raw_material_id=? AND field_code=?').get(taskId, raw.id, 'demo_feed_mass_t');
  if (!rawMetric) {
    db.prepare(`
      INSERT INTO task_raw_material_metric_values
        (task_id, task_raw_material_id, field_code, field_name, value_number, unit, data_source)
      VALUES (?, ?, 'demo_feed_mass_t', '演示原料投料量', 50, 't', 'demo_seed')
    `).run(taskId, raw.id);
  }
  const productMetric = db.prepare('SELECT id FROM task_product_result_values WHERE task_id=? AND field_code=?').get(taskId, 'demo_product_mass_t');
  if (!productMetric) {
    db.prepare(`
      INSERT INTO task_product_result_values
        (task_id, field_code, field_name, current_value_number, target_value_number, actual_value_number, unit, grade_result, conclusion_flag, data_source)
      VALUES (?, 'demo_product_mass_t', '演示针状焦产量', 42, 45, 42, 't', 'A', 'pass', 'demo_seed')
    `).run(taskId);
  }
  // Keep the economics-only task limited to quantity lines. Quality metrics
  // belong to the production/feedback task; adding them here would make the
  // global legacy quality link participate in this custom price book and
  // correctly turn the formal calculation into draft_incomplete.
  db.prepare(`
    DELETE FROM task_product_result_values
     WHERE task_id=? AND field_code='prod_needle_coke_true_density' AND data_source='demo_seed'
  `).run(taskId);
  return { bookId, taskId, packId };
}

function ensureEconomicProcessMetric(db, taskId) {
  let area = db.prepare(
    "SELECT id FROM task_device_areas WHERE task_id=? AND area_code='demo-econ-feed' LIMIT 1",
  ).get(taskId);
  if (!area) {
    area = { id: Number(db.prepare(`
      INSERT INTO task_device_areas (task_id, area_code, area_name, area_index, constraint_summary, expert_note)
      VALUES (?, 'demo-econ-feed', '演示经济投料区', 1, 'DEVELOPMENT demo quantity only', '与完整经济账套绑定的可覆盖过程测点')
    `).run(taskId).lastInsertRowid) };
  }
  let stage = db.prepare(
    "SELECT id FROM task_process_stages WHERE task_id=? AND stage_code='demo-econ-stage' LIMIT 1",
  ).get(taskId);
  if (!stage) {
    stage = { id: Number(db.prepare(`
      INSERT INTO task_process_stages
        (task_id, task_device_area_id, stage_code, stage_name, stage_index, stage_goal, stage_constraint, stage_note)
      VALUES (?, ?, 'demo-econ-stage', '演示投料阶段', 1, '构造可复现的经济数量输入', '仅 DEVELOPMENT 使用', '演示 What-if 输入测点')
    `).run(taskId, area.id).lastInsertRowid) };
  }
  let unit = db.prepare(
    "SELECT id FROM task_process_units WHERE task_id=? AND unit_code='demo-econ-feed-unit' LIMIT 1",
  ).get(taskId);
  if (!unit) {
    unit = { id: Number(db.prepare(`
      INSERT INTO task_process_units
        (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit, constraint_summary)
      VALUES (?, ?, 'demo-econ-feed-unit', '演示投料单元', 'feed', 1, 1, '仅 DEVELOPMENT 使用')
    `).run(taskId, stage.id).lastInsertRowid) };
  }
  const metric = db.prepare(`
    SELECT id FROM task_process_metric_values
     WHERE task_id=? AND field_code='demo_feed_mass_t' AND data_source='demo_seed'
     ORDER BY id LIMIT 1
  `).get(taskId);
  if (!metric) {
    db.prepare(`
      INSERT INTO task_process_metric_values
        (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name,
         setpoint_value, actual_value, average_value, max_value, min_value, fluctuation_value,
         unit, is_external_send, expert_comment, current_value, sampled_at, data_source)
      VALUES (?, ?, ?, 'demo_feed_mass_t', '演示原料投料量', 50, 50, 50, 52, 48, 1, 't', 1,
              'DEVELOPMENT demo quantity only', 50, ?, 'demo_seed')
    `).run(taskId, stage.id, unit.id, DEMO_TIME);
  }
}

function assertWhatIfOverrideWiring(taskId, fieldCode) {
  const processRepository = require(dist('repositories', 'process-repository')).processRepository;
  const taskContextBuilder = require(dist('services', 'task-context-builder')).taskContextBuilder;
  const detail = processRepository.getTaskDetail(taskId);
  if (!detail) throw new Error(`What-if 演示任务 ${taskId} 缺少任务上下文`);
  const context = taskContextBuilder.build(detail);
  const matches = [];
  const layer3 = context && Array.isArray(context.layer3_process_dynamic)
    ? context.layer3_process_dynamic : [];
  for (const area of layer3) {
    for (const stage of Array.isArray(area.stages) ? area.stages : []) {
      for (const unit of Array.isArray(stage.units) ? stage.units : []) {
        for (const metric of Array.isArray(unit.metrics) ? unit.metrics : []) {
          if (metric && metric.field_code === fieldCode) {
            matches.push({
              area_code: area.area_code,
              stage_code: stage.stage_code,
              unit_code: unit.unit_code,
              actual_value: metric.actual_value,
              current_value: metric.current_value,
            });
          }
        }
      }
    }
  }
  if (matches.length === 0) {
    throw new Error(`What-if 演示字段 ${fieldCode} 未进入六层过程上下文: ${JSON.stringify({
      device_areas: detail.device_areas.map(x => ({ id: x.id, area_code: x.area_code })),
      process_stages: detail.process_stages.map(x => ({ id: x.id, task_process_device_area_id: x.task_process_device_area_id, task_device_area_id: x.task_device_area_id, stage_code: x.stage_code })),
      process_units: detail.process_units.map(x => ({ id: x.id, task_process_stage_id: x.task_process_stage_id, unit_code: x.unit_code })),
      process_metrics: detail.process_metric_values.filter(x => x.field_code === fieldCode).map(x => ({ id: x.id, task_process_unit_id: x.task_process_unit_id, field_code: x.field_code, actual_value: x.actual_value, current_value: x.current_value })),
      layer3_area_count: layer3.length,
    })}`);
  }
  return matches;
}

function canonicalFirstTimestampsForDemoReceipt(db, batchId) {
  const { createDemoHistorianReader } = require(dist('services', 'authorized-historian-reader'));
  const reader = createDemoHistorianReader(db, {
    processCode: PROCESS_CODE, packId: DEMO_HISTORIAN_PACK_ID, purpose: 'receipt',
  });
  if (!reader.allowedBatchIds.includes(Number(batchId))) {
    throw new Error('演示历史回执不属于当前工艺与演示包，拒绝读取其规范字段事实');
  }
  const firstByField = new Map();
  let cursor;
  do {
    const page = reader.readReceiptContribution({ batchId: Number(batchId), pageSize: 1000, ...(cursor ? { cursor } : {}) });
    for (const point of page.points) {
      if (!point.sources.some(source => source.receiptId === Number(batchId))) continue;
      const prior = firstByField.get(point.fieldCode);
      if (!prior || point.sampledAt < prior) firstByField.set(point.fieldCode, point.sampledAt);
    }
    if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) {
      throw new Error('演示历史回执读取分页游标缺失或未前进');
    }
    cursor = page.nextCursor || undefined;
  } while (cursor);
  return firstByField;
}

function seedHistorianReceipt(db, _writeImportReceipt, findReceiptBySha, recordAggregateFileLineage) {
  const points = [];
  const fields = [
    ['h101_outlet_temp', i => 484 + (i % 5) * 0.5],
    ['dc101_top_pressure', i => 0.19 + (i % 4) * 0.002],
    ['calcination_temp', i => 1260 + (i % 5) * 1.5],
    ['c101_top_temp', i => 428 + (i % 3) * 0.8],
  ];
  for (let i = 0; i < 25; i += 1) {
    const at = new Date(Date.parse('2026-06-20T08:00:00Z') + i * 10 * 60 * 1000).toISOString();
    for (const [fieldCode, value] of fields) points.push({ field_code: fieldCode, sampled_at: at, value: value(i) });
  }
  const payload = JSON.stringify({ fixture: 'needle-coke-development-demo', points });
  const fileSha256 = sha256(payload);
  const receipt = findReceiptBySha(fileSha256, db);
  let batchId;
  db.transaction(() => {
    if (receipt) {
      batchId = Number(receipt.batch_id);
      const current = db.prepare(`SELECT file_name,process_code,data_origin,pack_id
        FROM historian_import_batches WHERE batch_id=?`).get(batchId);
      if (!current || current.file_name !== 'DEMO-NC-HISTORIAN-20260620.csv' || current.process_code !== PROCESS_CODE) {
        throw new Error('同文件 SHA 已属于其他回执，拒绝覆盖其来源或工艺');
      }
      if (current.data_origin === 'IMPORTED') throw new Error('同文件 SHA 已属于正式导入回执，拒绝改标为演示数据');
      const isOwnDemo = current.data_origin === 'SYNTHETIC_DEMO' && current.pack_id === DEMO_HISTORIAN_PACK_ID;
      const isKnownLegacySeed = current.data_origin === 'LEGACY_EXISTING' && current.pack_id == null;
      if (!isOwnDemo && !isKnownLegacySeed) throw new Error('同文件 SHA 来源或演示包不匹配，拒绝复用该回执');
      db.prepare(`
        UPDATE historian_import_batches
           SET file_name=?, row_count=?, time_from=?, time_to=?, status='processed',
               imported_by=?, process_code=?, source_declared_by=?, source_declared_at=?,
               data_origin='SYNTHETIC_DEMO',pack_id=?
         WHERE batch_id=?
      `).run(
        'DEMO-NC-HISTORIAN-20260620.csv', points.length,
        '2026-06-20T08:00:00.000Z', '2026-06-20T12:00:00.000Z',
        'system_demo_seed', PROCESS_CODE, 'system_demo_seed', DEMO_TIME, DEMO_HISTORIAN_PACK_ID, batchId,
      );
    } else {
      const inserted = db.prepare(`INSERT INTO historian_import_batches
        (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,process_code,
         source_declared_by,source_declared_at,data_origin,pack_id)
        VALUES (?,?,?, ?,?,'processed',?,?,?,?,'SYNTHETIC_DEMO',?)`).run(
        'DEMO-NC-HISTORIAN-20260620.csv', fileSha256, points.length,
        '2026-06-20T08:00:00.000Z', '2026-06-20T12:00:00.000Z',
        'system_demo_seed', PROCESS_CODE, 'system_demo_seed', DEMO_TIME, DEMO_HISTORIAN_PACK_ID,
      );
      batchId = Number(inserted.lastInsertRowid);
    }
    const raw = require(dist('services', 'historian-raw-layer'));
    const byTag = new Map(fields.map(([fieldCode]) => [raw.normalizeRawTag(`DEMO:${fieldCode}`), {
      field_code: fieldCode, scale: 1, offset: 0,
    }]));
    const binding = { byTag, ignored: new Set() };
    const existingBinding = db.prepare(`SELECT mapping_revision,profile_id,profile_version,reason
      FROM historian_receipt_bindings WHERE batch_id=? ORDER BY id DESC LIMIT 1`).get(batchId);
    if (existingBinding) {
      if (existingBinding.reason !== 'IMPORT' || existingBinding.mapping_revision != null || existingBinding.profile_id != null || existingBinding.profile_version != null) {
        throw new Error('演示回执已有非初始绑定，拒绝覆盖当前绑定事实');
      }
    } else {
      db.prepare(`INSERT INTO historian_receipt_bindings
        (batch_id,mapping_revision,reason,actor_name,created_at)
        VALUES (?,NULL,'IMPORT','system_demo_seed',?)`).run(batchId, DEMO_TIME);
    }
    for (let columnIndex = 0; columnIndex < fields.length; columnIndex += 1) {
      const [fieldCode, valueAt] = fields[columnIndex];
      const tag = `DEMO:${fieldCode}`;
      const normalized = raw.normalizeRawTag(tag);
      const expected = [];
      for (let i = 0; i < 25; i += 1) {
        expected.push({
          sampledAt: new Date(Date.parse('2026-06-20T08:00:00Z') + i * 10 * 60 * 1000).toISOString().slice(0, 19),
          value: valueAt(i),
        });
      }
      const existingColumn = db.prepare(`SELECT column_index FROM historian_raw_blocks
        WHERE batch_id=? AND raw_tag_normalized=? ORDER BY column_index LIMIT 1`).get(batchId, normalized);
      if (existingColumn) {
        const actual = [...raw.iterateRawReadings(db, batchId, new Set([normalized]))]
          .filter(reading => reading.columnIndex === Number(existingColumn.column_index))
          .map(({ sampledAt, value }) => ({ sampledAt, value }));
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(`演示原值列 ${fieldCode} 与固定演示样本不一致，拒绝重写`);
        }
      } else {
        const nextColumn = Number(db.prepare('SELECT COALESCE(MAX(column_index),-1)+1 AS n FROM historian_raw_blocks WHERE batch_id=?').get(batchId).n);
        raw.writeRawColumn(db, batchId, { tag, columnIndex: nextColumn }, expected);
      }
    }
    const derived = raw.deriveReceiptFields(db, batchId, binding, new Set(fields.map(([fieldCode]) => fieldCode)));
    if (derived.rejected !== 0 || derived.fields.length !== fields.length) {
      throw new Error(`演示历史规范字段推导不完整：${JSON.stringify(derived)}`);
    }
  })();
  const firstByField = canonicalFirstTimestampsForDemoReceipt(db, batchId);
  const existingLineage = new Set(
    db.prepare('SELECT field_code FROM data_lineage_records WHERE import_batch_id=?').all(batchId)
      .map(row => String(row.field_code)),
  );
  const missingFields = fields
    .map(([fieldCode]) => fieldCode)
    .filter(fieldCode => !existingLineage.has(fieldCode) && firstByField.has(fieldCode));
  if (missingFields.length > 0) {
    const lineage = recordAggregateFileLineage({
      batchId, fileName: 'DEMO-NC-HISTORIAN-20260620.csv', fileSha256,
      sourceSystem: 'DCS_FILE_EXPORT', declaredBy: 'system_demo_seed', declaredAt: DEMO_TIME,
      fields: missingFields.map(fieldCode => ({ fieldCode, tag: `DEMO:${fieldCode}`, firstTimestamp: firstByField.get(fieldCode) })),
      verificationStatus: 'VERIFIED', qualityGrade: 'A', qualityCode: 'DEMO_VERIFIED',
    }, db);
    if (lineage.records !== missingFields.length || lineage.skipped.length > 0) {
      throw new Error(`demo import lineage incomplete: ${JSON.stringify(lineage)}`);
    }
  }
  return { batchId, fileSha256, pointCount: points.length };
}

function ensureDemoReceiptLineage(db, recordAggregateFileLineage) {
  const receipts = db.prepare(`
    SELECT batch_id, file_name, file_sha256, source_declared_by, source_declared_at
      FROM historian_import_batches
     WHERE process_code=? AND data_origin='SYNTHETIC_DEMO' AND pack_id=?
     ORDER BY batch_id
  `).all(PROCESS_CODE, DEMO_HISTORIAN_PACK_ID);
  const existing = db.prepare(
    'SELECT field_code FROM data_lineage_records WHERE entity_type=\'import_batch\' AND import_batch_id=?',
  );
  for (const receipt of receipts) {
    const already = new Set(existing.all(receipt.batch_id).map(row => String(row.field_code)));
    const firstByField = canonicalFirstTimestampsForDemoReceipt(db, Number(receipt.batch_id));
    const missing = [...firstByField].map(([field_code, first_timestamp]) => ({ field_code, first_timestamp }))
      .filter(row => !already.has(String(row.field_code)));
    if (missing.length === 0) continue;
    const lineage = recordAggregateFileLineage({
      batchId: Number(receipt.batch_id),
      fileName: receipt.file_name,
      fileSha256: receipt.file_sha256,
      sourceSystem: 'DEMO_SEED_RECEIPT',
      declaredBy: receipt.source_declared_by || DEMO_SOURCE,
      declaredAt: receipt.source_declared_at || DEMO_TIME,
      fields: missing.map(row => ({
        fieldCode: String(row.field_code),
        tag: `DEMO:RECEIPT:${receipt.batch_id}:${row.field_code}`,
        firstTimestamp: row.first_timestamp,
      })),
      verificationStatus: 'VERIFIED',
      qualityGrade: 'A',
      qualityCode: 'DEMO_RECEIPT_VERIFIED',
    }, db);
    if (lineage.records !== missing.length || lineage.skipped.length > 0) {
      throw new Error(`existing demo receipt lineage incomplete for ${receipt.batch_id}: ${JSON.stringify(lineage)}`);
    }
  }
}

function ensureProductionBatch(db, input) {
  const now = nowIso();
  const existing = db.prepare('SELECT id FROM production_batches WHERE id=?').get(input.id);
  if (!existing) {
    db.prepare(`
      INSERT INTO production_batches
        (id, process_code, batch_type, batch_no, start_time, end_time, status, product_code,
         source_system, source_record_id, data_quality_grade, locked_at, locked_by,
         created_at, updated_at, plant_code, unit_code, created_by_user_id)
      VALUES (?, ?, 'production', ?, ?, ?, ?, ?, 'DCS_FILE_EXPORT', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id, PROCESS_CODE, input.batchNo, input.start, input.end, input.status,
      'needle_coke_demo', input.id, input.grade, input.status === 'confirmed' ? now : null,
      input.status === 'confirmed' ? 'system_demo_seed' : null, DEMO_TIME, now,
      'DEMO-NC-PLANT', 'COKE-LINE-1', input.userId,
    );
  } else {
    db.prepare(`
      UPDATE production_batches
         SET process_code=?, status=?, start_time=?, end_time=?, data_quality_grade=?,
             locked_at=CASE WHEN ?='confirmed' THEN COALESCE(locked_at, ?) ELSE locked_at END,
             locked_by=CASE WHEN ?='confirmed' THEN COALESCE(locked_by, 'system_demo_seed') ELSE locked_by END,
             updated_at=?
       WHERE id=?
    `).run(PROCESS_CODE, input.status, input.start, input.end, input.grade, input.status, now, input.status, now, input.id);
  }
}

function seedBatchRelations(db, receiptBatchId, admin) {
  const batches = [
    { id: 'DEMO-NC-PROD-BATCH-001', batchNo: 'NC-DEMO-PROD-001', status: 'confirmed', grade: 'A', start: '2026-06-20T08:00:00', end: '2026-06-20T12:30:00' },
    { id: 'DEMO-NC-PROD-BATCH-002', batchNo: 'NC-DEMO-PROD-002', status: 'confirmed', grade: 'A', start: '2026-06-20T08:00:00', end: '2026-06-20T12:30:00' },
    { id: 'DEMO-NC-PROD-BATCH-HOLD', batchNo: 'NC-DEMO-HOLD-001', status: 'draft', grade: 'C', start: '2026-06-21T08:00:00', end: '2026-06-21T12:30:00' },
  ];
  for (const batch of batches) ensureProductionBatch(db, { ...batch, userId: admin.userId });
  const lotId = 'DEMO-NC-MATERIAL-LOT-001';
  db.prepare(`
    INSERT INTO material_lots
      (id, material_code, material_name, supplier_id, supplier_lot_no, received_at, quantity, quantity_unit,
       storage_location, source_system, source_record_id, quality_grade, created_at)
    VALUES (?, 'FCC-SLURRY', '演示 FCC 油浆', 'DEMO-SUPPLIER', 'DEMO-LOT-20260620', ?, 120, 't', 'DEMO-TANK-01', 'DCS_FILE_EXPORT', ?, 'A', ?)
    ON CONFLICT(id) DO UPDATE SET quality_grade='A', quantity=120
  `).run(lotId, '2026-06-19T10:00:00.000Z', lotId, DEMO_TIME);
  const link = db.prepare('SELECT id FROM batch_material_links WHERE batch_id=? AND material_lot_id=?').get(batches[0].id, lotId);
  if (!link) {
    db.prepare(`
      INSERT INTO batch_material_links (batch_id, material_lot_id, relation_type, quantity, unit, ratio, source_type, created_at)
      VALUES (?, ?, 'input', 50, 't', 1, 'demo_seed', ?)
    `).run(batches[0].id, lotId, DEMO_TIME);
  }
  const windows = [
    { id: 'DEMO-NC-PROD-WINDOW-001', batchId: batches[0].id, steadyId: 1 },
    { id: 'DEMO-NC-PROD-WINDOW-002', batchId: batches[1].id, steadyId: null },
  ];
  const upsertWindow = db.prepare(`
    INSERT INTO batch_process_windows
      (id, batch_id, process_code, equipment_node_id, window_start, window_end, window_type,
       steady_state_window_id, confidence, alignment_method, created_at)
    VALUES (?, ?, ?, NULL, '2026-06-20T09:00:00', '2026-06-20T12:00:00', 'steady', ?, 0.96, 'demo_seed:receipt_window', ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id=excluded.batch_id, process_code=excluded.process_code,
      window_start=excluded.window_start, window_end=excluded.window_end,
      window_type='steady', steady_state_window_id=excluded.steady_state_window_id,
      confidence=excluded.confidence, alignment_method=excluded.alignment_method
  `);
  for (const window of windows) upsertWindow.run(window.id, window.batchId, PROCESS_CODE, window.steadyId, DEMO_TIME);
  const quality = db.prepare(`
    INSERT INTO data_quality_assessments
      (id, entity_type, entity_id, batch_id, grade, completeness_score, consistency_score,
       range_score, timing_score, balance_score, overall_score, gate_status, rule_version, assessed_at, assessed_by)
    VALUES (?, 'production_batch', ?, ?, ?, 0.99, 0.98, 0.99, 0.98, NULL, ?, ?, 'demo-v1', ?, 'system_demo_seed')
    ON CONFLICT(id) DO UPDATE SET grade=excluded.grade, overall_score=excluded.overall_score,
      gate_status=excluded.gate_status, assessed_at=excluded.assessed_at
  `);
  quality.run('demo-quality-prod-001', batches[0].id, batches[0].id, 'A', 0.985, 'PASS', nowIso());
  quality.run('demo-quality-prod-002', batches[1].id, batches[1].id, 'A', 0.985, 'PASS', nowIso());
  quality.run('demo-quality-hold-001', batches[2].id, batches[2].id, 'C', 0.52, 'HOLD', nowIso());
  return { batches, windows, lotId, receiptBatchId };
}

function ensureProductionTask(productionBatchTaskService, batchId, admin, name) {
  const result = productionBatchTaskService.create({
    batch_id: batchId,
    task_name: name,
    target_summary: '演示生产批次六层分析上下文，覆盖证据快照、推荐决策与执行反馈',
    idempotency_key: `demo-production-task:${batchId}`,
    creator_name: admin.name,
    creator_user_id: admin.userId,
    creator_role: 'admin',
    responsible_user_id: admin.userId,
    executor_user_id: admin.userId,
    task_type: 'current_optimization',
    confidentiality_level: 'normal',
  });
  return result;
}

function ensureRecommendation(recommendationRepository, db, taskId, code, decisionValue) {
  let row = db.prepare('SELECT * FROM recommendations WHERE task_id=? AND recommendation_code=?').get(taskId, code);
  if (!row) {
    recommendationRepository.saveRecommendations(taskId, [{
      recommendation_code: code,
      recommendation_type: 'process_adjustment',
      goal_type: 'quality_target',
      goal_text: '在质量合格的前提下稳定针状焦煅烧温度',
      action_target_type: 'metric',
      action_target_code: 'h101_outlet_temp',
      action_target_name: '一号加热炉出口温度',
      action_direction: 'decrease',
      suggested_range_min: 482,
      suggested_range_max: 486,
      unit: '℃',
      priority_level: 'high',
      risk_level: 'medium',
      constraint_notes: '不得超过演示工艺安全边界；仅用于 DEVELOPMENT 演示',
      risk_notes: '调整过快可能导致产品物性波动',
      evidence_rules_json: JSON.stringify({ source: 'demo_seed', rule: 'temperature_window' }),
      evidence_experiences_json: JSON.stringify([]),
      evidence_cases_json: JSON.stringify([]),
      model_reasoning_summary: '演示模型依据窗口均值和质量目标生成',
      confidence_level: 'medium',
      confidence_score: 0.86,
      source_provider_id: 'demo_seed',
      source_model_name: 'needle-coke-demo-model',
    }]);
    row = db.prepare('SELECT * FROM recommendations WHERE task_id=? AND recommendation_code=?').get(taskId, code);
  }
  if (!row) throw new Error(`recommendation was not created for task ${taskId}`);
  if (row.expert_decision_status === 'pending') {
    recommendationRepository.decideRecommendation(Number(row.id), {
      expert_decision_status: 'accepted',
      final_execution_value: decisionValue,
      expert_feedback_note: '演示专家已接受；仅用于本机开发库链路验收',
    });
  }
  return Number(row.id);
}

function ensureDecisionFinalized(db, taskStateMachine, taskId, admin) {
  let row = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(taskId);
  if (!row) throw new Error(`task ${taskId} is missing`);
  if (row.task_status === 'draft' || row.task_status === 'ready_for_review' || row.task_status === 'result_generated') {
    const from = row.task_status;
    db.prepare(`
      UPDATE analysis_tasks SET task_status='awaiting_expert_decision', analysis_completed_at=COALESCE(analysis_completed_at, ?), updated_at=? WHERE id=?
    `).run(DEMO_TIME, nowIso(), taskId);
    db.prepare(`
      INSERT INTO workflow_action_logs
        (entity_type, entity_id, action, from_status, to_status, actor_user_id, actor_name, actor_role, note, content_sha256)
      VALUES ('task', ?, 'demo_seed_prepare_decision', ?, 'awaiting_expert_decision', ?, ?, 'admin', 'development demo fixture', ?)
    `).run(taskId, from, admin.userId, admin.name, sha256(`${taskId}|${from}|awaiting_expert_decision`));
    row = { task_status: 'awaiting_expert_decision' };
  }
  if (row.task_status === 'awaiting_expert_decision') {
    const changed = taskStateMachine.transition(taskId, 'decision_finalized', admin.name);
    if (!changed) throw new Error(`task ${taskId} could not transition to decision_finalized`);
  }
  const current = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(taskId);
  if (!current || !['decision_finalized', 'awaiting_feedback', 'feedback_completed'].includes(current.task_status)) {
    throw new Error(`task ${taskId} is not decision-ready: ${current && current.task_status}`);
  }
  return current.task_status;
}

async function seedWhatIf(whatIfService, db, economic) {
  const overridesJson = JSON.stringify({ demo_feed_mass_t: 47 });
  const contextWiring = assertWhatIfOverrideWiring(economic.taskId, 'demo_feed_mass_t');
  const existing = db.prepare('SELECT id,result_json FROM whatif_runs WHERE task_id=? AND overrides_json=? ORDER BY id DESC LIMIT 1').get(economic.taskId, overridesJson);
  if (existing) {
    let result = null;
    try { result = JSON.parse(existing.result_json); } catch { result = null; }
    // Any warning that still names the stable demo override means the stored
    // result predates the complete graph/economics fixture and must be rebuilt.
    const staleIgnoredOverride = Array.isArray(result?.warnings)
      && result.warnings.some(w => String(w).includes('demo_feed_mass_t'));
    if (!staleIgnoredOverride) return { runId: Number(existing.id), reused: true, contextWiring };
    // The first attempt ran before the custom graph metric was registered and
    // persisted an explicitly degraded result. Remove only that stable demo
    // snapshot plus its manifest so the same scenario can be recalculated
    // against the now-complete graph/economics contract.
    db.transaction(() => {
      const manifest = db.prepare("SELECT id FROM decision_run_manifests WHERE entity_type='whatif_snapshot' AND entity_id=?").get(existing.id);
      if (manifest) {
        db.prepare('DELETE FROM decision_run_snapshots WHERE manifest_id=?').run(manifest.id);
        db.prepare('DELETE FROM decision_run_manifests WHERE id=?').run(manifest.id);
      }
      db.prepare('DELETE FROM whatif_runs WHERE id=?').run(existing.id);
    })();
  }
  const econCalcService = require(dist('services', 'economic-calc-service')).economicCalcService;
  const preview = econCalcService.calcWithOverrides(economic.taskId, { demo_feed_mass_t: 47 }, economic.bookId);
  if (preview.status !== 'complete') {
    throw new Error(`demo What-if economics incomplete: ${JSON.stringify(preview.missing_inputs)}`);
  }
  const result = await whatIfService.saveRun({ taskId: economic.taskId, bookId: economic.bookId, overrides: { demo_feed_mass_t: 47 } });
  return { runId: result.runId, manifestId: result.manifestId, reused: false, status: result.result.formal_status, contextWiring };
}

function ensureGrant(governanceService, actor, db, targetUserId, duty, action, resourceId, processCode) {
  const existing = db.prepare(`
    SELECT id FROM governance_acl_grants
     WHERE user_id=? AND business_duty=? AND action=? AND resource_type='MODEL_VALIDATION'
       AND resource_id=? AND COALESCE(process_code,'')=COALESCE(?, '') AND revoked_at IS NULL
     LIMIT 1
  `).get(targetUserId, duty, action, resourceId, processCode);
  if (!existing) {
    governanceService.grantAccess(actor, targetUserId, duty, {
      action, resource_type: 'MODEL_VALIDATION', resource_id: resourceId,
      scope: processCode ? { process_code: processCode } : {},
    });
  }
}

function ensureProductionBatchExecuteGrant(governanceService, db, admin, batchId) {
  const existing = db.prepare(`
    SELECT id FROM governance_acl_grants
     WHERE user_id=? AND business_duty='PROCESS_ENGINEER' AND action='EXECUTE'
       AND resource_type='PRODUCTION_BATCH' AND resource_id=? AND revoked_at IS NULL
     LIMIT 1
  `).get(admin.userId, batchId);
  if (!existing) {
    const actor = { userId: admin.userId, name: admin.name, role: 'admin' };
    governanceService.grantAccess(actor, admin.userId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: batchId,
      scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', batchId),
    });
  }
}

function seedModelGovernance(db, admin, modelRegistryService, governanceService) {
  const validatorId = ensureUser(db, 'demo-model-validator', '模型演示验证员', admin.passwordHash);
  const activatorId = ensureUser(db, 'demo-model-activator', '模型演示发布员', admin.passwordHash);
  const trainer = { userId: admin.userId, name: admin.name, role: 'admin' };
  const validator = { userId: validatorId, name: '模型演示验证员', role: 'admin' };
  const activator = { userId: activatorId, name: '模型演示发布员', role: 'admin' };
  ensureGrant(governanceService, trainer, db, admin.userId, 'MODEL_TRAINER', 'CREATE', '*', PROCESS_CODE);

  const snapshot = JSON.stringify({
    schema_version: 1, data_origin: 'SYNTHETIC_DEMO', process_code: PROCESS_CODE,
    source: 'development_demo_seed', sample_count: 320,
    feature_field_codes: ['h101_outlet_temp', 'dc101_top_pressure', 'calcination_temp'],
    target_field_codes: ['prod_needle_coke_true_density'],
  });
  const datasetSha = sha256(snapshot);
  let candidate = db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?').get(PROCESS_CODE, datasetSha);
  if (!candidate) {
    candidate = { id: Number(db.prepare(`
      INSERT INTO model_training_candidates
        (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name)
       VALUES (?, 'IMPORTED_DATASET', 'development_demo_seed:needle_coke:v1', ?, ?, 'consumed', ?)
    `).run(PROCESS_CODE, snapshot, datasetSha, admin.name).lastInsertRowid) };
  }
  const trainingRunId = 'demo-training-needle-coke-v1';
  const paths = {
    snapshot_path: '/development/demo-artifacts/needle-coke/v1/dataset.json',
    artifact_paths: {
      model_meta: '/development/demo-artifacts/needle-coke/v1/model_meta.json',
      scaler: '/development/demo-artifacts/needle-coke/v1/scaler.pkl',
      models: ['/development/demo-artifacts/needle-coke/v1/model-density.pkl'],
    },
  };
  const config = { feature_field_codes: ['h101_outlet_temp', 'dc101_top_pressure', 'calcination_temp'], target_field_codes: ['prod_needle_coke_true_density'], model_type: 'xgboost', data_origin: 'SYNTHETIC_DEMO' };
  // V6.7 J78（负责人 2026-09-20 裁定：**种子不该自称已验证**）。
  //
  // 这里原先只写 `{ r2: 0.91 }`，既没有 `validation_available` 也没有 `skill_score`，
  // 而 `model-registry-service` 的 J31 闸要求 `validation_available === true`、
  // J33 闸要求对训练集均值基线的技能分 ⇒ 演示库的模型走注册链会被拒（脚本本身也会抛错）。
  //
  // 修法**不是**把 `validation_available` 填成 true 让它过闸——那是让 SYNTHETIC_DEMO
  // 冒充"已交叉验证"，会在 J55 刚清理干净的准入证据口径上重新开一个后门。
  // 正解是**补齐字段、取值如实**：这批演示数据根本没跑过交叉验证，就写 false。
  // 于是注册链会如实拒绝，而拒绝的理由是人话（见 J31 闸的原因文案）。
  const metrics = {
    status: {
      prod_needle_coke_true_density: {
        r2: 0.91,
        // 如实：演示数据集没有跑交叉验证，这个 r2 是训练集内指标，天然乐观。
        validation_available: false,
        validation_mode: 'NONE',
        skill_score: null,
      },
    },
    version: { version_id: 6401, training_run_id: trainingRunId, sample_count: 320, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
  };
  const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: datasetSha, data_origin: 'SYNTHETIC_DEMO' };
  let run = db.prepare('SELECT id FROM model_training_runs WHERE training_run_id=?').get(trainingRunId);
  if (!run) {
    run = { id: Number(db.prepare(`
      INSERT INTO model_training_runs
        (candidate_id, process_code, source_type, source_reference, training_run_id, training_config_json,
         dataset_snapshot_json, dataset_sha256, training_metrics_json, validation_json, artifact_paths_json,
         status, created_by_user_id, created_by_name, started_at, finished_at)
       VALUES (?, ?, 'LOCAL_TRAINING', 'development_demo_seed:needle_coke:v1', ?, ?, ?, ?, ?, ?, ?, 'validated', ?, ?, ?, ?)
    `).run(
      candidate.id, PROCESS_CODE, trainingRunId, JSON.stringify(config), snapshot, datasetSha,
      JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), admin.userId, admin.name, DEMO_TIME, '2026-06-20T13:00:00.000Z',
    ).lastInsertRowid) };
  }
  // J78：演示模型**不进注册链**。上面的收据如实写着「没跑过交叉验证」，
  // 注册闸据此拒绝是正确行为——种子不该绕过它，也不该替它把话说圆。
  //
  // ⚠ 直接的后果，交付时必须说清楚：**演示库里不会有"生效模型"**，
  // 因而依赖生效模型的演示路径（ML 预测、带预测的决策建议）在演示库上走不通。
  // 要演示模型治理全流程，得用真实训练数据跑一次真训练。
  let registry = db.prepare('SELECT * FROM ml_model_registry WHERE training_run_evidence_id=?').get(run.id);
  if (!registry) {
    console.log('[seed] 演示模型停在训练完成态：演示数据未跑交叉验证，按 J31/J33 口径不进注册链。');
    console.log('[seed] ⇒ 演示库没有生效模型；ML 预测与带预测的决策建议在演示库上不可用（这是有意为之，不是缺陷）。');
    return { registryId: null, trainingRunId, validatorId, activatorId };
  }
  ensureGrant(governanceService, trainer, db, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(registry.id), null);
  ensureGrant(governanceService, trainer, db, validatorId, 'MODEL_VALIDATOR', 'APPROVE', String(registry.id), null);
  ensureGrant(governanceService, trainer, db, activatorId, 'MODEL_ACTIVATOR', 'ACTIVATE', String(registry.id), null);
  if (registry.status === 'candidate') registry = modelRegistryService.validate(registry.id, validator);
  if (registry.status === 'validated') registry = modelRegistryService.approve(registry.id, '演示数据集验证通过；仅限 DEVELOPMENT 本地验收', validator);
  if (registry.status === 'approved') registry = modelRegistryService.activate(registry.id, '演示模型发布到本地开发运行态', activator);

  db.prepare(`
    INSERT INTO model_qualifications
      (id, model_registry_id, qualification_status, engineering_complete, evidence_complete,
       training_batch_count, validation_batch_count, training_time_start, training_time_end,
       validation_time_start, validation_time_end, raw_material_domain_json, operating_domain_json,
       engineering_tolerance_json, validation_metrics_json, ood_metrics_json, shadow_metrics_json,
       qualified_by, qualified_at, created_at, updated_at, assessed_by_user_id)
    VALUES (?, ?, 'VALIDATED', 1, 0, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET model_registry_id=excluded.model_registry_id,
      qualification_status='VALIDATED', engineering_complete=1, evidence_complete=0,
      validation_metrics_json=excluded.validation_metrics_json, updated_at=excluded.updated_at,
      assessed_by_user_id=excluded.assessed_by_user_id
  `).run(
    'demo-qualification-needle-coke-v1', registry.id,
    DEMO_TIME, '2026-06-20T13:00:00.000Z', DEMO_TIME, '2026-06-20T13:00:00.000Z',
    JSON.stringify({ density: [1.07, 1.10] }), JSON.stringify({ h101_outlet_temp: [480, 490], dc101_top_pressure: [0.18, 0.22] }),
    JSON.stringify({ max_step_change: { h101_outlet_temp: 4 } }), JSON.stringify({ prod_needle_coke_true_density: { r2: 0.91, passed: true } }),
    JSON.stringify({ ood: 'unknown', note: 'synthetic demo' }), JSON.stringify({ shadow_r2: 0.88 }),
    '模型演示验证员', DEMO_TIME, DEMO_TIME, nowIso(), validatorId,
  );
  db.prepare(`
    INSERT INTO model_validation_runs
      (id, model_registry_id, validation_type, dataset_snapshot_id, metrics_json, "pass", executed_at, executed_by, executed_by_user_id)
     VALUES (?, ?, 'TIME_HOLDOUT', 'demo-dataset-needle-coke-v1', ?, 1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET model_registry_id=excluded.model_registry_id,
      metrics_json=excluded.metrics_json, "pass"=1, executed_at=excluded.executed_at,
      executed_by=excluded.executed_by, executed_by_user_id=excluded.executed_by_user_id
  `).run('demo-validation-needle-coke-v1', registry.id, JSON.stringify({ r2: 0.91, rmse: 0.018, source: 'SYNTHETIC_DEMO' }), nowIso(), '模型演示验证员', validatorId);
  return { registryId: Number(registry.id), trainingRunId, validatorId, activatorId };
}

function seedPredictionObservation(db, model, taskId, batchId) {
  db.prepare(`
    INSERT INTO prediction_observations
      (id, model_registry_id, task_id, batch_id, target_field_code, predicted_value,
       predicted_lower, predicted_upper, actual_value, actual_unit, error_value, error_percent, observed_at, created_at)
    VALUES (?, ?, ?, ?, 'prod_needle_coke_true_density', 2.125, 2.105, 2.145, 2.13, 'g/cm³', -0.005, -0.235, ?, ?)
    ON CONFLICT(id) DO UPDATE SET model_registry_id=excluded.model_registry_id,
      task_id=excluded.task_id, batch_id=excluded.batch_id, predicted_value=excluded.predicted_value,
      actual_value=excluded.actual_value, observed_at=excluded.observed_at
  `).run('demo-prediction-needle-coke-001', model.registryId, taskId, batchId, '2026-06-20T12:30:00.000Z', nowIso());
}

function seedCaseReview(ruleRepository, db, taskId) {
  let row = db.prepare('SELECT * FROM case_reviews WHERE linked_task_id=? ORDER BY id LIMIT 1').get(taskId);
  if (!row) row = ruleRepository.createCaseReviewFromTask(taskId);
  if (!row) throw new Error(`case review could not be created for task ${taskId}`);
  const updated = ruleRepository.updateCaseReview(Number(row.id), {
    review_summary: '演示执行结果达到目标，已形成可复用案例。该案例仅用于 DEVELOPMENT 功能验收。',
    deviation_summary: '实际出口温度较建议值偏差 1℃，质量结果仍在演示容差内。',
    case_type: 'success', golden_flag: true, enabled: true,
  });
  return Number(updated.id);
}

async function main() {
  if (!fs.existsSync(DB_PATH)) throw new Error(`development database not found: ${DB_PATH}`);
  app.setPath('userData', USER_DATA);
  const database = require(dist('main', 'database'));
  database.initDatabase(DB_PATH);
  const db = database.getDatabase();
  try {
    const mode = db.prepare(`
      SELECT mode FROM system_runtime_profiles WHERE is_active=1 ORDER BY activated_at DESC LIMIT 1
    `).get();
    if (!mode || mode.mode !== 'DEVELOPMENT') throw new Error(`refuse to seed non-DEVELOPMENT database: ${mode && mode.mode}`);
    const admin = getAdmin(db);
    const taskCodeRow = db.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get('DEMO-NC-GOLDEN-001');
    if (!taskCodeRow) throw new Error('small demo golden task is missing; run scripts/init-and-seed.js first');
    repairSmallDemo(db, Number(taskCodeRow.id));

    const importReceipt = require(dist('services', 'import-receipt-service'));
    const historian = seedHistorianReceipt(db, null, importReceipt.findReceiptBySha, importReceipt.recordAggregateFileLineage);
    ensureDemoReceiptLineage(db, importReceipt.recordAggregateFileLineage);
    seedPlantCalendar(db);
    const economic = seedEconomicPack(db, admin);
    ensureEconomicProcessMetric(db, economic.taskId);
    const batchFacts = seedBatchRelations(db, historian.batchId, admin);
    const governance = require(dist('services', 'governance-service')).governanceService;
    for (const batch of batchFacts.batches.slice(0, 2)) {
      ensureProductionBatchExecuteGrant(governance, db, admin, batch.id);
    }

    const productionTaskService = require(dist('services', 'production-batch-task-service')).productionBatchTaskService;
    const recommendationRepository = require(dist('repositories', 'recommendation-repository')).recommendationRepository;
    const taskStateMachine = require(dist('services', 'task-state-machine')).taskStateMachine;
    const firstTask = ensureProductionTask(productionTaskService, batchFacts.batches[0].id, admin, '生产批次 NC-DEMO-PROD-001 分析任务');
    const secondTask = ensureProductionTask(productionTaskService, batchFacts.batches[1].id, admin, '生产批次 NC-DEMO-PROD-002 执行反馈任务');
    const firstRecommendationId = ensureRecommendation(recommendationRepository, db, firstTask.task_id, 'DEMO-NC-REC-001', 484);
    const secondRecommendationId = ensureRecommendation(recommendationRepository, db, secondTask.task_id, 'DEMO-NC-REC-002', 485);
    ensureDecisionFinalized(db, taskStateMachine, firstTask.task_id, admin);
    ensureDecisionFinalized(db, taskStateMachine, secondTask.task_id, admin);

    const feedbackService = require(dist('services', 'execution-feedback-workflow-service')).executionFeedbackWorkflowService;
    const currentSecondStatus = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(secondTask.task_id);
    if (currentSecondStatus.task_status !== 'feedback_completed') {
      feedbackService.submit({
        task_id: secondTask.task_id,
        recommendation_id: secondRecommendationId,
        actual_execution_note: '演示执行已完成，未发生中止。',
        actual_result_summary: '产品真密度 2.13 g/cm³，硫含量 0.40%，达到演示目标。',
        deviation_reason: '出口温度比建议值高 1℃，质量未受影响。',
        actual_values_json: JSON.stringify({ h101_outlet_temp: 485, calcination_temp: 1263, prod_needle_coke_true_density: 2.13 }),
        execution_trajectory: [
          { at: '2026-06-20T10:00:00.000Z', field_code: 'h101_outlet_temp', value: 484, unit: '℃' },
          { at: '2026-06-20T11:00:00.000Z', field_code: 'h101_outlet_temp', value: 485, unit: '℃' },
          { at: '2026-06-20T12:00:00.000Z', field_code: 'h101_outlet_temp', value: 485, unit: '℃' },
        ],
        executed_at: '2026-06-20T12:15:00.000Z',
        observation_started_at: '2026-06-20T11:30:00.000Z',
        observation_ended_at: '2026-06-20T12:20:00.000Z',
        observation_window: { start: '2026-06-20T11:30:00.000Z', end: '2026-06-20T12:20:00.000Z', timezone: 'Asia/Shanghai' },
        production_batch_id: batchFacts.batches[1].id,
        operating_snapshot: { h101_outlet_temp: 485, dc101_top_pressure: 0.194, calcination_temp: 1263 },
        actual_quality: { prod_needle_coke_true_density: 2.13, prod_needle_coke_sulfur: 0.40 },
        actual_energy: { electricity_kwh: 1200, fuel_gas_nm3: 820 },
        actual_revenue: 580000,
        idempotency_key: 'demo-feedback:DEMO-NC-PROD-BATCH-002:v1',
      }, { userId: admin.userId, name: admin.name, role: 'admin' });
    }

    const ruleRepository = require(dist('repositories', 'rule-repository')).ruleRepository;
    const caseId = seedCaseReview(ruleRepository, db, secondTask.task_id);
    const whatIfService = require(dist('services', 'whatif-service')).whatIfService;
    const whatIf = await seedWhatIf(whatIfService, db, economic);
    const model = seedModelGovernance(db, admin, require(dist('services', 'model-registry-service')).modelRegistryService, governance);
    seedPredictionObservation(db, model, secondTask.task_id, batchFacts.batches[1].id);

    const foreignKeys = db.pragma('foreign_key_check');
    const integrity = db.pragma('integrity_check', { simple: true });
    const quick = db.pragma('quick_check', { simple: true });
    if (foreignKeys.length !== 0 || integrity !== 'ok' || quick !== 'ok') {
      throw new Error(`post-seed database check failed: foreign_keys=${JSON.stringify(foreignKeys)}, integrity=${integrity}, quick=${quick}`);
    }
    const summary = {
      db_path: DB_PATH,
      runtime_mode: mode.mode,
      historian_receipt: historian,
      production_batches: batchFacts.batches.map(x => x.id),
      production_tasks: { decision_finalized_task_id: firstTask.task_id, feedback_task_id: secondTask.task_id },
      recommendation_ids: [firstRecommendationId, secondRecommendationId],
      feedback_count: db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks WHERE task_id=?').get(secondTask.task_id).n,
      case_review_id: caseId,
      what_if: whatIf,
      economic_demo: economic,
      model_governance: model,
      counts: {
        production_batches: db.prepare('SELECT COUNT(*) AS n FROM production_batches').get().n,
        production_evidence_snapshots: db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n,
        whatif_runs: db.prepare('SELECT COUNT(*) AS n FROM whatif_runs').get().n,
        case_reviews: db.prepare('SELECT COUNT(*) AS n FROM case_reviews').get().n,
        model_training_runs: db.prepare('SELECT COUNT(*) AS n FROM model_training_runs').get().n,
        ml_model_registry: db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry').get().n,
        model_qualifications: db.prepare('SELECT COUNT(*) AS n FROM model_qualifications').get().n,
        prediction_observations: db.prepare('SELECT COUNT(*) AS n FROM prediction_observations').get().n,
      },
      checks: { foreign_key_check: 0, integrity_check: integrity, quick_check: quick },
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    try { database.closeDatabase(); } catch (_) {}
  }
}

module.exports = { seedHistorianReceipt, ensureDemoReceiptLineage, canonicalFirstTimestampsForDemoReceipt, DEMO_HISTORIAN_PACK_ID, PROCESS_CODE };

if (require.main === module) {
  app.whenReady().then(() => main()).then(() => app.quit()).catch(error => {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
  });
}
