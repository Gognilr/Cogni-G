/**
 * TC65-MECHANISM-HAS-DATA：R30 四处「机制建好了但从未被任何一行真实数据行使过」
 * 必须在交付语料上真的被行使过一次。
 *
 * 运行方式：
 *   node test/v65-r30-mechanism-has-data.js --artifact-dir <旧交付目录> --mode red
 *   node test/v65-r30-mechanism-has-data.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 四组各自的绿态判据（**不断言表行数**，一律断言"载荷本身站得住"）：
 *   ① 映射回执：mapping_scope=SCOPED，且 profile/revision/快照哈希/审批人五项非空；
 *      并能经真实服务入口 `MappingRevisionService.listFrozenReceiptsByScope('SCOPED')` 读回。
 *   ② 质量例外：resolved 同时存在两种取值；处理人不止一个；已处理行的处理人/处理时刻
 *      必须齐全，未处理行的两列必须为空（不允许出现"半处理"的行）。
 *   ③ 建议携证据：引用的 rule_code / experience_code / case_code 必须能解析回真行；
 *      被引用的经验与案例其来源任务**业务时刻必须早于**这条建议的提出时刻；
 *      evidence_fields 里的字段必须在 field_dictionary 里。
 *   ④ 可执行动作包：action_package_json 的 sha256 由产品自己的规范化函数复算必须一致；
 *      目标变量必须是字典声明的可操纵 MV；引用的证据快照必须解析得到真行。
 *
 * 另加两条本轮实测捞出的一致性断言：
 *   · 所有建议的 action_target_type 必须落在 ActionTargetType 枚举内（旧语料写的是 'field'）；
 *   · 建议的目标变量必须是可操纵 MV（否则语料在建议调一个字典说不能调的变量）。
 *
 * 数据库只读。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const ACTION_TARGET_TYPES = new Set(['area', 'stage', 'unit', 'metric']);
const PACK_ID = 'v65-needle-coke-3y';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function loadArtifact(artifactDir) {
  const dbPath = path.join(artifactDir, 'chemical-decision.db');
  assert.ok(fs.existsSync(dbPath), `交付数据库不存在：${dbPath}`);
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { generated_at: new Date().toISOString(), source: 'isolated-seed-database' };
  return { dbPath, manifest };
}

function openDatabase(dbPath) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only=ON');
  return db;
}

function parseJsonColumn(raw, label) {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    assert.ok(Array.isArray(parsed), `${label} 不是数组：${String(raw).slice(0, 80)}`);
    return parsed;
  } catch (error) {
    throw new Error(`${label} 不是合法 JSON：${String(raw).slice(0, 80)}`);
  }
}

// ── ① 映射回执 ──────────────────────────────────────────────────────────────
function mappingFacts(db) {
  const byScope = db.prepare(`SELECT mapping_scope, COUNT(*) AS n
    FROM historian_import_mapping_receipts GROUP BY 1 ORDER BY 1`).all();
  const incomplete = db.prepare(`SELECT COUNT(*) AS n FROM historian_import_mapping_receipts
    WHERE mapping_scope='SCOPED' AND (profile_id IS NULL OR profile_version IS NULL
      OR mapping_revision IS NULL OR mapping_snapshot_sha256 IS NULL
      OR rule_approved_by_name IS NULL)`).get().n;
  return { by_scope: byScope, scoped_incomplete: Number(incomplete) };
}

/** 经真实服务入口读回，而不是再写一遍 SQL。 */
function mappingReadableThroughService(dbPath) {
  const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
  const { MappingRevisionService } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
  const Database = require('better-sqlite3');
  const handle = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const service = new MappingRevisionService(new MappingRevisionRepository(handle), { write() { /* 只读复核不落审计 */ } });
    const receipts = service.listReceiptsByScope('SCOPED', 5);
    assert.ok(Array.isArray(receipts), 'listReceiptsByScope 未返回数组');
    // 只数条数等于没读——逐条要求服务返回的回执确实带着来源档案三元组。
    for (const receipt of receipts) {
      assert.strictEqual(receipt.mapping_scope, 'SCOPED', `服务返回了非 SCOPED 回执：${JSON.stringify(receipt).slice(0, 200)}`);
      assert.ok(receipt.profile_id && receipt.profile_version && receipt.mapping_revision,
        `SCOPED 回执经服务读回后仍缺来源档案三元组：${JSON.stringify(receipt).slice(0, 200)}`);
    }
    return receipts.length;
  } finally {
    handle.close();
  }
}

// ── ② 质量例外处理 ──────────────────────────────────────────────────────────
function qualityEventFacts(db) {
  const byResolved = db.prepare(`SELECT resolved, COUNT(*) AS n
    FROM data_quality_events GROUP BY 1 ORDER BY 1`).all();
  const resolvers = db.prepare(`SELECT COUNT(DISTINCT resolved_by) AS n
    FROM data_quality_events WHERE resolved=1`).get().n;
  const halfResolved = db.prepare(`SELECT COUNT(*) AS n FROM data_quality_events
    WHERE (resolved=1 AND (resolved_by IS NULL OR resolved_at IS NULL))
       OR (resolved=0 AND (resolved_by IS NOT NULL OR resolved_at IS NOT NULL))`).get().n;
  return { by_resolved: byResolved, distinct_resolvers: Number(resolvers), half_resolved: Number(halfResolved) };
}

// ── ③ 建议携证据 ────────────────────────────────────────────────────────────
function evidenceFacts(db) {
  const rows = db.prepare(`SELECT id, task_id, created_at, action_target_code,
      evidence_rules_json, evidence_experiences_json, evidence_cases_json,
      evidence_fields_json, citations_json
    FROM recommendations
    WHERE pack_id=? AND evidence_rules_json IS NOT NULL
    ORDER BY id`).all(PACK_ID);
  const ruleExists = db.prepare('SELECT 1 FROM constraint_rules WHERE rule_code=?');
  const expSource = db.prepare(`SELECT t.created_at AS source_at
    FROM expert_experiences e LEFT JOIN analysis_tasks t ON t.id=e.source_task_id
    WHERE e.experience_code=?`);
  const caseSource = db.prepare(`SELECT t.created_at AS source_at
    FROM case_reviews c JOIN analysis_tasks t ON t.id=c.linked_task_id WHERE c.case_code=?`);
  const fieldExists = db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?');

  const dangling = [];
  const outOfOrder = [];
  let citationCount = 0;
  let experienceCount = 0;
  let caseCount = 0;
  let fieldCount = 0;
  // 逐目标覆盖：只数总量会让"902 条里只有 1 条引到经验"照样过门（实测出现过这个状态）。
  const targetsWithExperience = new Set();
  const targetsWithCase = new Set();
  const allTargets = new Set();
  for (const row of rows) {
    allTargets.add(row.action_target_code);
    if (row.evidence_experiences_json) targetsWithExperience.add(row.action_target_code);
    if (row.evidence_cases_json) targetsWithCase.add(row.action_target_code);
  }
  for (const row of rows) {
    for (const rule of parseJsonColumn(row.evidence_rules_json, `建议 ${row.id} 的 evidence_rules_json`) || []) {
      if (!ruleExists.get(rule.rule_code)) dangling.push({ recommendation_id: row.id, kind: 'rule', code: rule.rule_code });
    }
    for (const item of parseJsonColumn(row.evidence_experiences_json, `建议 ${row.id} 的 evidence_experiences_json`) || []) {
      experienceCount += 1;
      const source = expSource.get(item.experience_code);
      if (!source) { dangling.push({ recommendation_id: row.id, kind: 'experience', code: item.experience_code }); continue; }
      // source_at 为空 = 该经验没有来源任务（外部录入的长期知识），不参与时间先后判定。
      if (source.source_at && String(source.source_at) >= String(row.created_at)) {
        outOfOrder.push({ recommendation_id: row.id, kind: 'experience', code: item.experience_code,
          source_at: source.source_at, proposed_at: row.created_at });
      }
    }
    for (const item of parseJsonColumn(row.evidence_cases_json, `建议 ${row.id} 的 evidence_cases_json`) || []) {
      caseCount += 1;
      const source = caseSource.get(item.case_code);
      if (!source) { dangling.push({ recommendation_id: row.id, kind: 'case', code: item.case_code }); continue; }
      if (String(source.source_at) >= String(row.created_at)) {
        outOfOrder.push({ recommendation_id: row.id, kind: 'case', code: item.case_code,
          source_at: source.source_at, proposed_at: row.created_at });
      }
    }
    for (const field of parseJsonColumn(row.evidence_fields_json, `建议 ${row.id} 的 evidence_fields_json`) || []) {
      fieldCount += 1;
      if (!fieldExists.get(field)) dangling.push({ recommendation_id: row.id, kind: 'field', code: field });
    }
    citationCount += (parseJsonColumn(row.citations_json, `建议 ${row.id} 的 citations_json`) || []).length;
  }
  return {
    with_evidence: rows.length,
    experience_refs: experienceCount,
    case_refs: caseCount,
    field_refs: fieldCount,
    citation_refs: citationCount,
    targets: [...allTargets].sort(),
    targets_without_experience: [...allTargets].filter(code => !targetsWithExperience.has(code)).sort(),
    targets_without_case: [...allTargets].filter(code => !targetsWithCase.has(code)).sort(),
    dangling,
    out_of_order: outOfOrder,
  };
}

// ── ④ 可执行动作包 ──────────────────────────────────────────────────────────
function actionPackageFacts(db) {
  const { recommendationActionPackageSha256 } = require(path.join(root, 'dist', 'shared', 'contracts', 'recommendation-action'));
  const rows = db.prepare(`SELECT r.id, r.action_target_code, r.expert_decision_status,
      r.action_package_json, r.action_package_sha256,
      f.is_manipulable, f.variable_role
    FROM recommendations r
    LEFT JOIN field_dictionary f ON f.field_code=r.action_target_code
    WHERE r.pack_id=? AND r.action_package_json IS NOT NULL
    ORDER BY r.id`).all(PACK_ID);
  const snapshotExists = db.prepare('SELECT 1 FROM production_evidence_snapshots WHERE id=?');
  const hashMismatch = [];
  const notManipulable = [];
  const danglingSnapshot = [];
  for (const row of rows) {
    const parsed = JSON.parse(row.action_package_json);
    if (recommendationActionPackageSha256(parsed) !== row.action_package_sha256) {
      hashMismatch.push(row.id);
    }
    if (Number(row.is_manipulable) !== 1 && row.variable_role !== 'MV') notManipulable.push(row.id);
    const snapshotId = parsed.approval_evidence && parsed.approval_evidence.evidence_snapshot_id;
    if (snapshotId && !snapshotExists.get(snapshotId)) danglingSnapshot.push({ id: row.id, snapshot_id: snapshotId });
  }
  return {
    packages: rows.length,
    pending_packages: rows.filter(row => row.expert_decision_status === 'pending').length,
    hash_mismatch: hashMismatch,
    non_manipulable_target: notManipulable,
    dangling_snapshot: danglingSnapshot,
  };
}

// ── 一致性附加项 ────────────────────────────────────────────────────────────
function coherenceFacts(db) {
  const targetTypes = db.prepare(`SELECT action_target_type, COUNT(*) AS n
    FROM recommendations WHERE pack_id=? GROUP BY 1 ORDER BY 1`).all(PACK_ID);
  const nonManipulableTargets = db.prepare(`SELECT DISTINCT r.action_target_code AS code
    FROM recommendations r JOIN field_dictionary f ON f.field_code=r.action_target_code
    WHERE r.pack_id=? AND COALESCE(f.is_manipulable,0)<>1 AND COALESCE(f.variable_role,'')<>'MV'
    ORDER BY 1`).all(PACK_ID).map(row => row.code);
  return {
    target_types: targetTypes,
    illegal_target_types: targetTypes.filter(row => !ACTION_TARGET_TYPES.has(row.action_target_type)),
    non_manipulable_targets: nonManipulableTargets,
  };
}

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'v65-r30-mechanism-has-data.json'),
    `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

function run(mode, artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  let facts;
  try {
    facts = {
      mapping: mappingFacts(db),
      quality_events: qualityEventFacts(db),
      evidence: evidenceFacts(db),
      action_packages: actionPackageFacts(db),
      coherence: coherenceFacts(db),
    };
  } finally {
    db.close();
  }

  const scoped = facts.mapping.by_scope.find(row => row.mapping_scope === 'SCOPED');
  const resolvedStates = new Set(facts.quality_events.by_resolved.map(row => Number(row.resolved)));

  if (mode === 'red') {
    // 红态判据按 R30 原文逐条对照：四组必须**至少有一组**在旧语料上是空的，
    // 且这里逐条列出，避免"红了但红在别的地方"。
    const emptied = [];
    if (!scoped || Number(scoped.n) === 0) emptied.push('mapping_scope 无 SCOPED 回执');
    if (!resolvedStates.has(1)) emptied.push('data_quality_events 无任何已处理记录');
    if (facts.evidence.with_evidence === 0) emptied.push('recommendations 无任何携证据行');
    if (facts.action_packages.packages === 0) emptied.push('recommendations 无任何可执行动作包');
    if (facts.coherence.illegal_target_types.length > 0) {
      emptied.push(`action_target_type 越界：${JSON.stringify(facts.coherence.illegal_target_types)}`);
    }
    assert.ok(emptied.length > 0, `R30 红态未复现任何空机制：${JSON.stringify(facts)}`);
    const receipt = {
      gate: 'TC65-MECHANISM-HAS-DATA', result: 'RED',
      generated_at: manifest.generated_at, empty_mechanisms: emptied, facts,
      source: 'readonly-delivery-sql',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
    return;
  }

  assert.strictEqual(mode, 'green', `R30 mode 不支持：${mode}`);

  // ① 映射回执
  assert.ok(scoped && Number(scoped.n) > 0,
    `映射回执没有任何 SCOPED：${JSON.stringify(facts.mapping.by_scope)}`);
  assert.strictEqual(facts.mapping.scoped_incomplete, 0,
    `存在 SCOPED 回执但档案/版本/快照哈希/审批人不全：${facts.mapping.scoped_incomplete} 条`);
  const readable = mappingReadableThroughService(dbPath);
  assert.ok(readable > 0, 'SCOPED 回执无法经 MappingRevisionService 服务入口读回');

  // ② 质量例外处理
  assert.ok(resolvedStates.has(0) && resolvedStates.has(1),
    `质量例外的处理状态只有一种取值：${JSON.stringify(facts.quality_events.by_resolved)}`);
  assert.ok(facts.quality_events.distinct_resolvers >= 2,
    `已处理例外的处理人只有 ${facts.quality_events.distinct_resolvers} 个，处理人维度仍是常量`);
  assert.strictEqual(facts.quality_events.half_resolved, 0,
    `存在处理状态与处理人/处理时刻不一致的例外：${facts.quality_events.half_resolved} 条`);

  // ③ 建议携证据
  assert.ok(facts.evidence.with_evidence > 0, '没有任何建议携带证据引用');
  assert.ok(facts.evidence.experience_refs > 0 && facts.evidence.case_refs > 0,
    `证据面只填了规则：经验引用 ${facts.evidence.experience_refs}，案例引用 ${facts.evidence.case_refs}`);
  // 逐目标覆盖：总量 > 0 挡不住"902 条里只有 1 条引到经验"，实测出现过这个状态。
  assert.ok(facts.evidence.targets.length >= 2,
    `携证据的建议只覆盖 ${facts.evidence.targets.length} 个目标，逐目标判据在此规模上恒真`);
  assert.deepStrictEqual(facts.evidence.targets_without_experience, [],
    `这些目标下没有任何一条建议引到专家经验：${JSON.stringify(facts.evidence.targets_without_experience)}`);
  assert.deepStrictEqual(facts.evidence.targets_without_case, [],
    `这些目标下没有任何一条建议引到案例复盘：${JSON.stringify(facts.evidence.targets_without_case)}`);
  assert.ok(facts.evidence.citation_refs > 0, '没有任何建议携带知识引用（citations_json 仍全空）');
  assert.deepStrictEqual(facts.evidence.dangling, [],
    `证据引用解析不到真行：${JSON.stringify(facts.evidence.dangling.slice(0, 10))}`);
  assert.deepStrictEqual(facts.evidence.out_of_order, [],
    `引用了比建议本身更晚才产生的经验/案例：${JSON.stringify(facts.evidence.out_of_order.slice(0, 10))}`);

  // ④ 可执行动作包
  assert.ok(facts.action_packages.packages > 0, '没有任何可执行动作包');
  assert.ok(facts.action_packages.pending_packages > 0,
    '动作包全部挂在已决策建议上——产品只允许决策前生成动作包，语料形态与状态机矛盾');
  assert.deepStrictEqual(facts.action_packages.hash_mismatch, [],
    `动作包正文与哈希不一致：${JSON.stringify(facts.action_packages.hash_mismatch)}`);
  assert.deepStrictEqual(facts.action_packages.non_manipulable_target, [],
    `动作包指向非可操纵变量：${JSON.stringify(facts.action_packages.non_manipulable_target)}`);
  assert.deepStrictEqual(facts.action_packages.dangling_snapshot, [],
    `动作包引用的证据快照不存在：${JSON.stringify(facts.action_packages.dangling_snapshot)}`);

  // 一致性附加项
  assert.deepStrictEqual(facts.coherence.illegal_target_types, [],
    `建议的 action_target_type 越出枚举：${JSON.stringify(facts.coherence.illegal_target_types)}`);
  assert.deepStrictEqual(facts.coherence.non_manipulable_targets, [],
    `语料在建议调整字典判为不可操纵的变量：${JSON.stringify(facts.coherence.non_manipulable_targets)}`);

  const receipt = {
    gate: 'TC65-MECHANISM-HAS-DATA', result: 'GREEN',
    generated_at: manifest.generated_at,
    mapping_receipts_readable_through_service: readable,
    facts,
    source: 'readonly-delivery-sql',
  };
  writeReceipt(evidenceDir, receipt);
  console.log(JSON.stringify(receipt));
}

// R6 用 `process.execPath`（= electron.exe）spawn 本脚本；Electron 下顶层未捕获异常
// 不会结束进程，必须两条路径都显式落退出码（与 R22/R25/R27 同因）。
try {
  run(arg('--mode') || 'green', requiredPath('--artifact-dir'),
    arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined);
  process.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}
