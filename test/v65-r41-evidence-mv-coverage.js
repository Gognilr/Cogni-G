'use strict';

/**
 * TC65-R41-EVIDENCE-MV-COVERAGE：v2 权威证据快照的 MV 维必须在语料侧真实成立。
 *
 * 背景：`production-evidence-gate-service.evaluate()` 的 MV 维判据是
 * 「`consumer_refs.target_field_code` 指定的目标字段，必须同时 ① 在 field_dictionary
 * 里是可操纵变量、② 在这份快照冻结下来的 authoritative facts 里有一个有限数值」。
 * 只要②不成立，`dims.mv` 就是 `NON_MV`，`evaluate()` 短路成 `BLOCKED`——这是正确的
 * 产品行为（宣称对某个 MV 给建议，却没有冻结该 MV 的当值，等于无锚）。
 *
 * 本门守的是**语料侧**必须把这个前提喂对：`publishSeedEvidenceSnapshots()` 送进 C1
 * 发布入口的每一个任务，都必须先把该任务证据窗内的全部过程量事实落表，而不是只落
 * 其中一个字段。R34 在 `createFeedbackForTask` 里补的「提出时刻权威当前值」回填只写
 * 单个建议目标字段，恰好把 R23 那句 `existingProcessFacts.n === 0` 的"没人填过就整窗
 * 填一遍"守卫顶掉了，于是 36 个候选里 23 个只带着一个非 MV 目标的事实去发布。
 *
 * 运行方式：
 *   electron --no-sandbox test/v65-r41-evidence-mv-coverage.js \
 *     --work   <一次性工作目录（本门会把语料复制进去再改写）> \
 *     [--corpus <已有的 seed-factory 语料 chemical-decision.db；不给则自动生成 40 天夹具>] \
 *     [--dist  <编译输出根目录，默认仓库 dist/>]
 * 不给 --corpus 时本门自带夹具生成（约 20 秒），可以独立挂链，不依赖三年交付语料。
 *
 * 本门**直接驱动生产代码**：调用 seed-factory 自己的 `publishSeedEvidenceSnapshots()`
 * 与产品的 C1 发布入口，不重写任何一份判据副本。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

// E2：经济模块默认关闭后 seed-factory 不再生成经济价格账套/核算快照（见方案 §5 T2-1）；
// 本门发布候选取自 `economic_calculation_runs`（R23），与「经济模块是否下线」这个
// UI/IPC 层开关无关，故显式打开生成态——与 v65-s3-timeline.js / v65-s12-delivery.js
// 等同链兄弟门口径一致。
process.env.COGNIG_ECONOMICS = '1';

const GATE = 'TC65-R41-EVIDENCE-MV-COVERAGE';
const PROCESS_CODE = 'needle_coke';
const MARKER = 'V65_SYNTHETIC_DEMO';
const SEED_ADMIN_USERNAME = 'v65_seed_admin';
const MODEL_VERSION = 'v65-seed-needle-coke-2.0.0';
/**
 * 空集下断言 002~005 会全部恒真，所以先钉一条规模下限：`taskValues` 取 36 个任务作为
 * 发布候选，其中按批次质量等级（A/B）筛掉几个是正常的，但不该少于 30 条真发出来的
 * 快照。低于这条就说明夹具本身没跑起来，必须红，而不是"没有 BLOCKED 所以绿"。
 */
const MIN_SNAPSHOTS = 30;

function arg(name) {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith('--') ? value : undefined;
}

const corpusPath = arg('--corpus');
const workDir = arg('--work');
const distRoot = path.resolve(arg('--dist') || path.join(__dirname, '..', 'dist'));
// 缺 `--work` 时自建一次性目录，而不是 exit 2。理由是接线纪律：本门要挂进
// `test:v65-light`，而 npm script 里硬写一个固定临时路径会在并发/残留时互相污染，
// 反过来又逼着调用方去清理。这里用 mkdtemp 保证每次调用互不干扰；显式传 `--work`
// 的既有用法（子代理的红绿复跑、指定语料复核）原样保留。
const workRoot = workDir
  ? path.resolve(workDir)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r41-'));
fs.mkdirSync(workRoot, { recursive: true });
// userData 必须在 whenReady 之前指向工作目录，否则归档库/快照会写回当前用户目录。
app.setPath('userData', workRoot);
if (!(process.env.ML_MODEL_DIR || '').trim()) {
  process.env.ML_MODEL_DIR = path.join(workRoot, 'ml', 'models');
}

/**
 * 不给 `--corpus` 时本门自己生成夹具语料：`--span-days 40` 是**能复现该缺陷的最小规模**。
 * 规模不能再小的原因是实测出来的，不是拍的：`createTaskChain` 的任务数恒为 450、
 * `taskValues` 恒取其中 36 个作发布候选，而经济血缘 id 是按 (批次, 字段) 唯一的
 * （`${MARKER}-ECON-${batch}-${field}`）。批次少于 ~38 个时多个候选任务会落在同一批次上、
 * 共用同一条经济血缘行，C1 就会以 `C1_FACT_INVALID` 拒发（--span-days 3 实测只发出 1 条
 * 快照后即抛错）。40 天 = 80 个批次，36 个候选各占一个批次，20 秒左右跑完。
 */
const FIXTURE_SPAN_DAYS = '40';
const FIXTURE_SEED = '76543210';

/**
 * R52②：`seedFactoryService.generate()` 在夹具生成过程中会经
 * `historianImportService.confirmWindows('ml_pool')` 真实调用
 * `mlBridgeService.trainFromSamples()`（POST /train），这条前置此前
 * 没有在链里声明也没有被拉起——CLI 子进程直连默认的 17765，本机没有
 * 常驻侧车时以 `net::ERR_CONNECTION_REFUSED` 退出码 1 收场。
 * 本门只消费 /train 的写入回执（不调用 predict/训练产物），与
 * `v65-s3-timeline.js`/`v65-s7-s10-capability.js`/`v65-s12-delivery.js`
 * 同链兄弟门一样，用 `helpers/v65-ml-contract-stub` 的隔离本机 HTTP 合约桩
 * 声明并顶上这条前置，不必拉起真实 Python 侧车。CLI 在独立子进程里运行，
 * 桩把 `NODE_ENV`/`COGNIPLANT_TEST_ML_SERVICE_URL` 写回 `process.env`，
 * 经 `generateFixtureCorpus()` 的 `{ ...process.env }` 原样透传给子进程。
 */
function generateFixtureCorpus(targetDbPath) {
  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, [
      '--no-sandbox', path.join(distRoot, 'tools', 'seed-factory', 'cli.js'),
      '--scenario', 'needle-coke',
      '--span-days', FIXTURE_SPAN_DAYS,
      '--seed', FIXTURE_SEED,
      '--db-path', targetDbPath,
    ], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    child.stdout.on('data', chunk => out.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => out.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) reject(new Error(`seed-factory CLI 退出码 ${code}：${Buffer.concat(out).toString('utf8').slice(-2000)}`));
      else resolve(targetDbPath);
    });
  });
}

const results = [];
function check(id, title, fn) {
  try {
    fn();
    results.push({ id, title, ok: true });
  } catch (error) {
    results.push({ id, title, ok: false, error: error && error.message ? error.message : String(error) });
  }
}

async function main() {
  await app.whenReady();
  let corpusFile;
  if (corpusPath) {
    corpusFile = path.resolve(corpusPath);
  } else {
    const fixtureDir = path.join(workRoot, 'fixture');
    fs.mkdirSync(fixtureDir, { recursive: true });
    const mlStub = await startV65MlContractStub();
    try {
      corpusFile = await generateFixtureCorpus(path.join(fixtureDir, 'chemical-decision.db'));
    } finally {
      await mlStub.close();
    }
  }
  const dbFile = path.join(workRoot, 'chemical-decision.db');
  fs.copyFileSync(corpusFile, dbFile);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(corpusFile + suffix)) fs.copyFileSync(corpusFile + suffix, dbFile + suffix);
  }

  const { initDatabase, getDatabase, closeDatabase } = require(path.join(distRoot, 'main', 'database.js'));
  initDatabase(dbFile);
  const { seedFactoryService } = require(path.join(distRoot, 'tools', 'seed-factory', 'service.js'));
  const db = getDatabase();

  const before = Number(db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=2').get().n);
  const model = db.prepare('SELECT id FROM ml_model_registry WHERE process_code=? AND model_version=?')
    .get(PROCESS_CODE, MODEL_VERSION);
  const admin = db.prepare('SELECT id FROM users WHERE username=?').get(SEED_ADMIN_USERNAME);
  assert.ok(model && admin, '语料库里没有 seed 模型或 seed 管理员，夹具不可用');

  // —— 真实驱动生产发布路径（seed-factory 的私有方法在运行时就是原型上的普通方法，
  //    这样才不会把 36 个候选的挑选口径在测试里再抄一遍）——
  let publishError = null;
  try {
    seedFactoryService.publishSeedEvidenceSnapshots(model.id, admin.id);
  } catch (error) {
    publishError = error && error.stack ? error.stack : String(error);
  }

  const rows = db.prepare(`SELECT id,task_id,evidence_status,data_grade,model_status,ood_status,rule_status,
      safety_status,economic_status,evidence_json
    FROM production_evidence_snapshots WHERE snapshot_contract_version=2 ORDER BY task_id`).all();
  const detail = rows.map(row => {
    let content = null;
    try { content = JSON.parse(row.evidence_json); } catch { content = null; }
    const gate = content && content.consumer_refs ? content.consumer_refs.evidence_gate : null;
    const facts = content && Array.isArray(content.facts) ? content.facts : [];
    const target = content && content.consumer_refs ? content.consumer_refs.target_field_code : null;
    return {
      task_id: row.task_id,
      evidence_status: row.evidence_status,
      target_field_code: target,
      mv_status: gate && gate.mv ? gate.mv.status : null,
      mv_fact_present: gate && gate.mv ? gate.mv.fact_present : null,
      reason_codes: gate && Array.isArray(gate.reasons) ? gate.reasons.map(r => `${r.dim}:${r.code}`) : [],
      fact_field_codes: facts.map(f => f.field_code),
      target_in_facts: !!target && facts.some(f => f.field_code === target),
      six_columns: [row.data_grade, row.model_status, row.ood_status, row.rule_status, row.safety_status, row.economic_status].join('/'),
    };
  });
  const blocked = detail.filter(d => d.evidence_status === 'BLOCKED');
  const nonBlocked = detail.filter(d => d.evidence_status !== 'BLOCKED');

  check('R41-001', '发布入口没有抛错，且确实新建了足够多的 v2 快照（防止空集恒真）', () => {
    assert.strictEqual(publishError, null, `publishSeedEvidenceSnapshots 抛错：${publishError}`);
    assert.strictEqual(before, 0, `夹具语料不应预先带 v2 快照，实测 ${before}`);
    assert.ok(rows.length >= MIN_SNAPSHOTS, `只发布了 ${rows.length} 条 v2 快照，低于规模下限 ${MIN_SNAPSHOTS}`);
  });

  check('R41-002', '每条 v2 快照都把它自己声明的 MV 目标字段冻结进了 facts', () => {
    const missing = detail.filter(d => !d.target_in_facts);
    assert.strictEqual(missing.length, 0,
      `${missing.length} 条快照的 target_field_code 不在 facts 里：`
      + missing.slice(0, 5).map(d => `task ${d.task_id} target=${d.target_field_code} facts=[${d.fact_field_codes.join(',')}]`).join(' | '));
  });

  check('R41-003', 'MV 维全部判到 MV_ACTIONABLE', () => {
    const nonMv = detail.filter(d => d.mv_status !== 'MV_ACTIONABLE');
    assert.strictEqual(nonMv.length, 0,
      `${nonMv.length} 条快照 mv=${nonMv.length ? nonMv[0].mv_status : ''}（fact_present=${nonMv.length ? nonMv[0].mv_fact_present : ''}）`);
  });

  check('R41-004', '没有任何 v2 快照落成 BLOCKED', () => {
    assert.strictEqual(blocked.length, 0,
      `${blocked.length}/${rows.length} 条 BLOCKED，首因码：`
      + JSON.stringify([...new Set(blocked.flatMap(d => d.reason_codes))]));
  });

  check('R41-005', '决策中心「待决策 + 带动作包」的可供给量等于已发布快照数', () => {
    // 与 buildSeedActionPackages() 的取数条件同口径：只有非 BLOCKED 的 v2 快照才建动作包。
    const supply = Number(db.prepare(`SELECT COUNT(*) AS n
      FROM production_evidence_snapshots s JOIN production_batches b ON b.id=s.batch_id
      WHERE s.snapshot_contract_version=2 AND s.evidence_status<>'BLOCKED' AND b.source_system=?`).get(MARKER).n);
    assert.ok(rows.length >= MIN_SNAPSHOTS, `快照总数 ${rows.length} 不足，供给量断言会恒真`);
    assert.strictEqual(supply, rows.length, `可建动作包的快照只有 ${supply}/${rows.length}`);
  });

  // 补齐缺失字段要再调一次 fillTaskFromWindowStats()，而它每次都新建一整套 area/stage/unit。
  // 不合并的话同一个装置区会在任务详情里出现两次——正是功能测试人员点进去就能看到的那一层。
  const structureDefects = [];
  for (const row of rows) {
    const dupArea = db.prepare(`SELECT area_code, COUNT(*) AS n FROM task_device_areas
      WHERE task_id=? GROUP BY area_code HAVING n>1`).all(row.task_id);
    const dupStage = db.prepare(`SELECT task_device_area_id, stage_code, COUNT(*) AS n FROM task_process_stages
      WHERE task_id=? GROUP BY task_device_area_id, stage_code HAVING n>1`).all(row.task_id);
    const dupUnit = db.prepare(`SELECT task_process_stage_id, unit_code, COUNT(*) AS n FROM task_process_units
      WHERE task_id=? GROUP BY task_process_stage_id, unit_code HAVING n>1`).all(row.task_id);
    const orphan = Number(db.prepare(`SELECT COUNT(*) AS n FROM task_process_metric_values v
      WHERE v.task_id=?
        AND (NOT EXISTS (SELECT 1 FROM task_process_stages s WHERE s.id=v.task_process_stage_id)
          OR NOT EXISTS (SELECT 1 FROM task_process_units u WHERE u.id=v.task_process_unit_id))`).get(row.task_id).n);
    if (dupArea.length || dupStage.length || dupUnit.length || orphan > 0) {
      structureDefects.push({ task_id: row.task_id, dup_area: dupArea, dup_stage: dupStage, dup_unit: dupUnit, orphan_values: orphan });
    }
  }
  check('R41-006', '补齐字段没有把任务层级结构写重（同一装置区不得出现两次），值行外键不悬空', () => {
    assert.strictEqual(structureDefects.length, 0,
      `${structureDefects.length} 个任务的层级结构有重复或悬空：${JSON.stringify(structureDefects.slice(0, 3))}`);
  });

  const failed = results.filter(r => !r.ok);
  console.log(JSON.stringify({
    gate: GATE,
    corpus: corpusFile,
    work_dir: workRoot,
    dist_root: distRoot,
    snapshots_total: rows.length,
    qualified: detail.filter(d => d.evidence_status === 'QUALIFIED').length,
    conditional: detail.filter(d => d.evidence_status === 'CONDITIONAL').length,
    experimental: detail.filter(d => d.evidence_status === 'EXPERIMENTAL').length,
    blocked: blocked.length,
    non_blocked: nonBlocked.length,
    blocked_reason_codes: [...new Set(blocked.flatMap(d => d.reason_codes))],
    structure_defects: structureDefects,
    structure_shape_sample: rows.slice(0, 3).map(row => ({
      task_id: row.task_id,
      areas: Number(db.prepare('SELECT COUNT(*) AS n FROM task_device_areas WHERE task_id=?').get(row.task_id).n),
      stages: Number(db.prepare('SELECT COUNT(*) AS n FROM task_process_stages WHERE task_id=?').get(row.task_id).n),
      units: Number(db.prepare('SELECT COUNT(*) AS n FROM task_process_units WHERE task_id=?').get(row.task_id).n),
      process_values: Number(db.prepare('SELECT COUNT(*) AS n FROM task_process_metric_values WHERE task_id=?').get(row.task_id).n),
    })),
    six_column_signature: [...new Set(detail.map(d => `${d.evidence_status}=>${d.six_columns}`))],
    per_snapshot: detail.map(d => ({
      task_id: d.task_id, status: d.evidence_status, mv: d.mv_status,
      target: d.target_field_code, target_in_facts: d.target_in_facts,
      facts: d.fact_field_codes, reasons: d.reason_codes,
    })),
    assertions: results,
    result: failed.length === 0 ? 'GREEN' : 'RED',
  }, null, 2));

  try { closeDatabase(); } catch { /* no-op */ }
  app.exit(failed.length === 0 ? 0 : 1);
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  app.exit(1);
});
