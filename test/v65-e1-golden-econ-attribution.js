'use strict';
/**
 * TC65-ECON-OFFLINE-1-ATTR · 黄金队列经济口径判据既存缺陷归因（V6.5 E1 / T1-7）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §1 判断三、§5 T1-7。
 *
 * ── 这是一条**归因门（characterization gate），不是修复** ────────────────────
 * T1-7 明确要求：**先归因登记，不在本任务修复**。把两件事混在一起，红态就无法归属。
 * 本门冻结的是当前**确实错误**的行为；谁来修，必须连同本门一起改，不能悄悄修好。
 *
 * ── 归因结论（本门每次运行都实测复现，不是文档转述）────────────────────────
 * `golden-cohort-service.ts` 的 `candidateAdmission()` 要求
 * `consumer_refs.golden_admission.economic_status ∈
 *  {EXPLAINABLE, PASS, PASSED, QUALIFIED, CONFIRMED}`。
 *
 *   ① **生产口径的四个合法值全部不在允许集内。** 权威枚举
 *      `production-evidence-gate-service.ts` 的 `EconomicStatus` 只有
 *      `ACTUAL_COMPLETE | ESTIMATED | SCENARIO | DECLARED_MISSING`，与上面五个值
 *      **零交集**——只要按生产口径填，判据必然判 `GOLDEN_ECONOMIC_STATUS_BLOCKED`。
 *   ② **更根本的一层：整个仓库没有任何非测试代码写 `golden_admission`。**
 *      `consumer_refs` 由发布方入参携带，真实链路从不带这个键，于是真实快照一律
 *      落到 `GOLDEN_ADMISSION_METADATA_MISSING`——`economic_status` 只是这条恒不
 *      满足判据里的一列。故本判据**当前不阻断任何真实功能**（黄金队列本来就空），
 *      也**不因经济下线而变化**：经济关不关，两条都同样成立。
 *   ③ 只有测试夹具用的 `EXPLAINABLE` 能通过——判据的允许集是照着夹具写的。
 *
 * ── 与经济下线的关系（判断三）──────────────────────────────────────────────
 * `production_evidence_snapshots.economic_status` 与 `BlockedReason.dim` 是另一套：
 * 后者取值里**没有 ECONOMIC**，无核算 = `DECLARED_MISSING` **永不阻断**。所以经济
 * 下线后生产证据快照、候选准入与发布链仍然成立，本门不涉及发布判据。
 *
 * 运行：electron --no-sandbox test/v65-e1-golden-econ-attribution.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const electron = require('electron');

const app = electron.app;
const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-08-01T00:00:00.000Z';
const WINDOW = { start: '2026-08-01T01:00:00.000Z', end: '2026-08-01T05:00:00.000Z', timezone: 'UTC' };
const MATCH = {
  product_code: 'E1-PRODUCT-A', recipe_code: 'E1-RECIPE-A', feed_family: 'E1-FEED-A',
  load_band: 'normal', season: 'summer', utility_regime: 'UTILITY-A',
  catalyst_age_band: 'CYCLE-1', equipment_age_band: 'EQUIP-1', cycle_phase: 'FILL',
  active_train: 'TRAIN-A', operating_mode: 'STEADY', load_value: 100, cycle_phase_hours: 8,
};
const BASE_ADMISSION = {
  data_quality_status: 'PASS', balance_status: 'PASS', safety_status: 'PASS',
  anomaly_status: 'CLOSED', authenticity_status: 'VERIFIED',
  unresolved_anomaly_count: 0, anomalies_closed: true,
};

/** 生产权威口径的四个合法值（源自 production-evidence-gate-service 的 EconomicStatus）。 */
const PRODUCTION_ECONOMIC_STATUSES = ['ACTUAL_COMPLETE', 'ESTIMATED', 'SCENARIO', 'DECLARED_MISSING'];

let assertions = 0;
function check(condition, message) { assertions += 1; assert.ok(condition, message); }
function finish(code) { try { app.exit(code); } catch (_) { process.exit(code); } }

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v65-e1-attr-'));
  const receipts = [];
  try {
    app.setPath('userData', dir);
    const database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'attr.db'));
    const db = database.getDatabase();
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { productionEvidenceGateService: gate } = require(path.join(ROOT, 'dist/services/production-evidence-gate-service'));
    const { artifactVersionService: artifacts } = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const { governanceService: governance } = require(path.join(ROOT, 'dist/services/governance-service'));
    const { goldenCohortService } = require(path.join(ROOT, 'dist/services/golden-cohort-service'));

    // ── ① 静态归因：允许集与生产口径零交集 ────────────────────────────────
    const cohortSrc = fs.readFileSync(path.join(ROOT, 'src/services/golden-cohort-service.ts'), 'utf8');
    const allowedRaw = (cohortSrc.match(/\['economic_status', \[([^\]]+)\]/) || [])[1];
    check(!!allowedRaw, 'golden-cohort-service 必须仍有 economic_status 准入判据（缺失说明已被改动，需重新归因）');
    const allowed = allowedRaw.split(',').map(x => x.trim().replace(/^'|'$/g, ''));
    const gateSrc = fs.readFileSync(path.join(ROOT, 'src/services/production-evidence-gate-service.ts'), 'utf8');
    const enumRaw = (gateSrc.match(/type EconomicStatus =([^;]+);/) || [])[1];
    check(!!enumRaw, 'production-evidence-gate-service 必须仍导出 EconomicStatus 权威枚举');
    const legal = enumRaw.split('|').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
    legal.sort();
    check(JSON.stringify(legal) === JSON.stringify([...PRODUCTION_ECONOMIC_STATUSES].sort()),
      `EconomicStatus 权威枚举已变化（实得 ${legal.join('/')}），归因结论须重取`);
    const intersection = allowed.filter(v => legal.includes(v));
    check(intersection.length === 0,
      `既存缺陷已被改动：允许集与生产口径出现交集 ${intersection.join('/')}。修复是好事，但必须连同本归因门一起改，不能悄悄修`);
    receipts.push(`允许集 [${allowed.join(', ')}] ∩ 生产口径 [${legal.join(', ')}] = ∅`);

    // ── ② 静态归因：没有任何非测试代码写 golden_admission ──────────────────
    const writers = [];
    const scan = (dirPath) => {
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const abs = path.join(dirPath, entry.name);
        if (entry.isDirectory()) { scan(abs); continue; }
        if (!/\.(ts|js)$/.test(entry.name)) continue;
        const src = fs.readFileSync(abs, 'utf8');
        // 只算"写入方"：读取点是 golden-cohort-service 自己那一处。
        if (/golden_admission\s*:/.test(src)) writers.push(path.relative(ROOT, abs));
      }
    };
    scan(path.join(ROOT, 'src'));
    scan(path.join(ROOT, 'tools'));
    check(writers.length === 0,
      `生产代码开始写 golden_admission 了（${writers.join(', ')}），归因②不再成立，须重新取证`);
    receipts.push('src/ 与 tools/ 下写入 golden_admission 的非测试代码：0 处');

    // ── ③ 运行时红态收据：真实链路 + 四个生产口径值逐个实跑 ────────────────
    const processCode = 'E1-ATTR-PC';
    const fieldCode = 'E1-ATTR-TEMP';
    const actorId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active,created_at)
      VALUES (?,?,?,?,1,?)`).run('e1-attr-admin', 'E1 Attr Admin', 'test-hash', 'admin', NOW).lastInsertRowid);
    const actor = { userId: actorId, name: 'E1 Attr Admin', role: 'admin' };
    governance.grantAccess(actor, actorId, 'PROCESS_ENGINEER', {
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: '*', scope: { process_code: processCode },
    });
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code) VALUES (?,?,?,?,?)`)
      .run(fieldCode, 'E1 attr temperature', '℃', 'temperature', processCode);
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type,process_code) VALUES (?,?,?,?,?)`)
      .run('E1-ATTR-PRODUCT', 'E1 attr quality', '%', 'quality', processCode);
    const node = graphRepository.addNode({ nodeType: 'reactor', displayName: 'E1 attr reactor', nodeCode: 'E1-R1', processCode, linkedFieldCode: fieldCode });
    graphRepository.bindMetric({ node_id: node.node_id, field_code: fieldCode, sort_order: 0, is_external_send: 1 });
    const anchorRows = artifacts.ensureCurrentAnchors(processCode, 'e1-attr-fixture', db);
    const anchors = { graph: anchorRows.graph, field_semantics: anchorRows.semantics, units: anchorRows.units, constraints: anchorRows.constraints };

    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,product_code,data_quality_grade,created_by_user_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const makeTask = (code, batchId, value) => {
      insertBatch.run(batchId, processCode, 'process', batchId.toUpperCase(), '2026-08-01T00:00:00.000Z', '2026-08-01T06:00:00.000Z',
        'confirmed', 'E1-PRODUCT-A', 'A', actorId, NOW, NOW);
      const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
        (task_code,task_name,task_type,task_status,feedback_status,creator_name,target_summary,process_code,production_batch_id,
         evidence_window_start,evidence_window_end,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        code, code, 'current_optimization', 'review_completed', 'completed', 'E1 attr fixture', 'E1 attr fixture',
        processCode, batchId, WINDOW.start, WINDOW.end, NOW, NOW).lastInsertRowid);
      const area = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`)
        .run(taskId, `${code}-A`, `${code} area`, 0).lastInsertRowid);
      const stage = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`)
        .run(taskId, area, `${code}-S`, `${code} stage`, 0).lastInsertRowid);
      const unit = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`)
        .run(taskId, stage, `${code}-U`, `${code} unit`, 'reactor', 0).lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values
        (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stage, unit, fieldCode, 'E1 attr temperature', value, '℃', '2026-08-01T03:00:00.000Z');
      db.prepare(`INSERT INTO task_product_result_values
        (task_id,field_code,field_name,current_value_number,actual_value_number,unit,sampled_at,grade_result,conclusion_flag)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(taskId, 'E1-ATTR-PRODUCT', 'E1 attr quality', 90, 90, '%', '2026-08-01T03:30:00.000Z', 'A', 'PASS');
      for (const [lineageId, codeField, lineValue, unitValue, entityType, at] of [
        [`${code}-temp-lineage`, fieldCode, value, '℃', 'task', '2026-08-01T03:00:00.000Z'],
        [`${code}-product-lineage`, 'E1-ATTR-PRODUCT', 90, '%', 'task_product_result', '2026-08-01T03:30:00.000Z'],
      ]) {
        db.prepare(`INSERT INTO data_lineage_records
          (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
           current_value_json,unit,timestamp,quality_code,batch_id,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          lineageId, entityType, String(taskId), codeField, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
          JSON.stringify(lineValue), unitValue, at, 'OK', batchId, NOW);
        db.prepare(`INSERT INTO data_usage_links (lineage_id,consumer_type,consumer_id,purpose,created_at) VALUES (?,?,?,?,?)`)
          .run(lineageId, 'task', String(taskId), 'E1 attr authoritative snapshot', NOW);
      }
      return { taskId, batchId };
    };
    const snapshotFor = (task, refs) => {
      const result = gate.createV2({
        task_id: task.taskId, batch_id: task.batchId, evidence_window: WINDOW, artifact_uids: anchors,
        consumer_refs: refs, actor_user_id: actorId, actor_name: actor.name, actor_role: actor.role,
      });
      assert.strictEqual(result.status, 'VALID', JSON.stringify(result));
      return result;
    };

    // 每个候选只在 economic_status 上有差别，其余维度全部对齐 → 排除理由必然可归因到经济列。
    const candidates = [
      ...PRODUCTION_ECONOMIC_STATUSES.map((status, i) => ({ label: status, batch: `e1-attr-gold-${i}`, admission: { ...BASE_ADMISSION, economic_status: status } })),
      { label: '真实链路形态（完全不带 golden_admission）', batch: 'e1-attr-gold-none', admission: null },
      { label: '夹具专用 EXPLAINABLE（对照组）', batch: 'e1-attr-gold-ctl', admission: { ...BASE_ADMISSION, economic_status: 'EXPLAINABLE' } },
    ];
    const snapshotByLabel = new Map();
    candidates.forEach((candidate, index) => {
      const task = makeTask(`E1-ATTR-GOLD-${index}`, candidate.batch, 10 + index);
      db.prepare(`INSERT INTO golden_batches (task_id,production_batch_id,label,pinned_at,is_active) VALUES (?,?,?,?,1)`)
        .run(task.taskId, candidate.batch, candidate.label, NOW);
      const refs = candidate.admission
        ? { golden_match_context: { ...MATCH }, golden_admission: candidate.admission }
        : { golden_match_context: { ...MATCH } };
      snapshotByLabel.set(candidate.label, snapshotFor(task, refs).id);
    });
    const currentTask = makeTask('E1-ATTR-CURRENT', 'e1-attr-current', 30);
    const currentSnapshot = snapshotFor(currentTask, { golden_match_context: { ...MATCH }, golden_admission: { ...BASE_ADMISSION, economic_status: 'EXPLAINABLE' } });

    const built = goldenCohortService.buildForSnapshot(currentSnapshot.id, db);
    const reasonsBySnapshot = new Map();
    for (const reason of built.exclusion_reasons || []) {
      if (!reason.candidate_snapshot_id) continue;
      if (!reasonsBySnapshot.has(reason.candidate_snapshot_id)) reasonsBySnapshot.set(reason.candidate_snapshot_id, []);
      reasonsBySnapshot.get(reason.candidate_snapshot_id).push(reason.code);
    }
    const memberIds = new Set((built.members || []).map(m => m.snapshot_id));

    for (const status of PRODUCTION_ECONOMIC_STATUSES) {
      const snapshotId = snapshotByLabel.get(status);
      const codes = reasonsBySnapshot.get(snapshotId) || [];
      check(!memberIds.has(snapshotId), `生产口径 economic_status=${status} 竟然入选了黄金队列——既存缺陷已变化，须重新归因`);
      check(codes.includes('GOLDEN_ECONOMIC_STATUS_BLOCKED'),
        `生产口径 economic_status=${status} 期望被 GOLDEN_ECONOMIC_STATUS_BLOCKED 排除，实得 [${codes.join(', ')}]`);
      receipts.push(`economic_status=${status} → 排除，理由码 ${codes.join('/')}`);
    }

    const noneId = snapshotByLabel.get('真实链路形态（完全不带 golden_admission）');
    const noneCodes = reasonsBySnapshot.get(noneId) || [];
    check(!memberIds.has(noneId), '不带 golden_admission 的真实形态竟然入选，归因②须重取');
    check(noneCodes.includes('GOLDEN_ADMISSION_METADATA_MISSING'),
      `真实链路形态期望 GOLDEN_ADMISSION_METADATA_MISSING，实得 [${noneCodes.join(', ')}]`);
    receipts.push(`不带 golden_admission（真实链路形态）→ 排除，理由码 ${noneCodes.join('/')}`);

    const ctlId = snapshotByLabel.get('夹具专用 EXPLAINABLE（对照组）');
    check(memberIds.has(ctlId),
      '对照组 EXPLAINABLE 未入选——说明本次排除并非经济列所致，收据不可归因到 economic_status，须查其它维度');
    receipts.push('对照组 EXPLAINABLE → 入选（证明其余维度全部对齐，排除确由经济列造成）');

    console.log('\n[TC65-E1-GOLDEN-ECON-ATTR] 红态收据（既存缺陷，本任务只归因不修复）：');
    for (const line of receipts) console.log(`  · ${line}`);
    console.log(`[TC65-E1-GOLDEN-ECON-ATTR] ${assertions} 条断言通过（冻结当前错误行为）。`);
    finish(0);
  } catch (error) {
    console.error('[TC65-E1-GOLDEN-ECON-ATTR] 失败：', error && error.message ? error.message : error);
    if (error && error.stack) console.error(error.stack);
    finish(1);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).catch(error => {
  console.error('[TC65-E1-GOLDEN-ECON-ATTR] 启动失败：', error);
  finish(2);
});
