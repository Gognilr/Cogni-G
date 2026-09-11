'use strict';

/**
 * TC66-R65-SEED-RESEED：随包语料植入判据与目标机残留自清理门。
 *
 * 守的能力是「**带语料的包自己收拾残留，不需要现场手动删数据目录**」。
 *
 * 缺陷原文（2026-09-10 现场）：`seedBundledDatabaseIfAbsent()` 只要在主库位置看到
 * `.db`/`-wal`/`-shm` 任一痕迹就整体放弃植入 → 装到用过的测试机上语料一个字节没进去 →
 * 演示账号不存在 → `auth:login` 对"用户名不存在"和"密码不对"返回同一句文案 →
 * 现场看到的现象是**密码错误**，唯一出路是人工 `rmdir`。
 *
 * ⚠ 断言纪律（[[vacuous-assertions-on-unforced-paths]] 已犯四次）：本门每条都断言
 * **红在哪一条**——判据返回的 `action` 值、残留的**顺序**、回滚后**哪些文件必须原地完好**，
 * 不使用"抛了错就算过"这类恒真形态。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const seed = require(path.join(root, 'dist', 'main', 'seed-db-residue'));
const layout = require(path.join(root, 'dist', 'main', 'user-data-layout'));

const MAIN = layout.MAIN_DB_FILE_NAME;
const ARCHIVE = layout.ARCHIVE_DB_FILE_NAME;
const SNAPSHOTS = layout.SNAPSHOT_DIR_NAME;

const failed = [];
const passed = [];
function check(name, fn) {
  try {
    fn();
    passed.push(name);
  } catch (error) {
    failed.push(`${name}: ${error && error.message}`);
  }
}

const silentLog = { info() {}, warn() {}, error() {} };

function tempRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cogni-r65-${label}-`));
}

/** 造一份随包语料目录（内容随便，判据只看大小/mtime）。 */
function makeCorpus(dir, mainBytes, archiveBytes) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MAIN), Buffer.alloc(mainBytes, 1));
  if (archiveBytes > 0) fs.writeFileSync(path.join(dir, ARCHIVE), Buffer.alloc(archiveBytes, 2));
  return dir;
}

/** 造一台"装过旧版本、跑起来过"的目标机数据目录。 */
function makeUsedDataDir(dir, opts) {
  const o = opts || {};
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MAIN), 'OLD-MAIN');
  fs.writeFileSync(path.join(dir, MAIN + '-wal'), 'OLD-WAL');
  fs.writeFileSync(path.join(dir, MAIN + '-shm'), 'OLD-SHM');
  fs.writeFileSync(path.join(dir, ARCHIVE), 'OLD-ARCHIVE');
  if (o.snapshots !== false) {
    fs.mkdirSync(path.join(dir, SNAPSHOTS), { recursive: true });
    fs.writeFileSync(path.join(dir, SNAPSHOTS, 'snapshot-1.db'), 'OLD-SNAP');
  }
  if (o.mlModels !== false) {
    fs.mkdirSync(path.join(dir, 'ml', 'models', 'needle_coke'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ml', 'models', 'needle_coke', 'model.pkl'), 'OLD-PKL');
  }
  return dir;
}

function planFor(srcDir, dataDir, extra) {
  return seed.planSeedDatabaseAction(Object.assign({
    srcDir, dataDir, appVersion: '1.1.5', keepExisting: false,
  }, extra || {}));
}

// ── A① 干净包 / 正式包：一个字节都不许碰 ─────────────────────────────────────
check('R65-A① 包内无 seed-db 时判 skip_no_corpus 且不列任何残留', () => {
  const dir = tempRoot('a1');
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));
  const plan = planFor(path.join(dir, 'no-such-seed-db'), dataDir);
  assert.strictEqual(plan.action, 'skip_no_corpus',
    `干净包必须判 skip_no_corpus，实得 ${plan.action}`);
  assert.strictEqual(plan.residue.length, 0, '干净包不得列出任何残留');
  assert.strictEqual(plan.origin, null, '干净包没有语料落款');
  // 前提断言：夹具确实造了一个"有库的目标机"，否则本条恒真。
  assert.ok(fs.existsSync(path.join(dataDir, MAIN)), '夹具前提：目标机必须确实有旧库');
});

// ── A② 全新安装 ─────────────────────────────────────────────────────────────
check('R65-A② 全新数据目录判 reseed 且残留为空', () => {
  const dir = tempRoot('a2');
  const src = makeCorpus(path.join(dir, 'seed-db'), 1024, 512);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const plan = planFor(src, dataDir);
  assert.strictEqual(plan.action, 'reseed', `全新目录必须判 reseed，实得 ${plan.action}`);
  assert.strictEqual(plan.residue.length, 0, '全新目录不该有残留');
  assert.ok(plan.origin && plan.origin.mainSize === 1024, '落款必须记下随包主库大小');
});

// ── A③ 缺陷本体：装到用过的机器上必须重植，而不是跳过 ───────────────────────
check('R65-A③ 用过的目标机判 reseed（缺陷原状是 skip），残留覆盖四类且 WAL 先于主库', () => {
  const dir = tempRoot('a3');
  const src = makeCorpus(path.join(dir, 'seed-db'), 2048, 256);
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));

  const plan = planFor(src, dataDir);
  assert.strictEqual(plan.action, 'reseed',
    `装到用过的机器上必须自动重植；判成 ${plan.action} 就是现场那条"演示账号不存在"缺陷`);

  const rels = plan.residue.map(e => e.rel);
  for (const expected of [MAIN, MAIN + '-wal', MAIN + '-shm', ARCHIVE, SNAPSHOTS, path.join('ml', 'models')]) {
    assert.ok(rels.includes(expected), `残留必须覆盖 ${expected}，实得 ${rels.join('、')}`);
  }

  // 顺序不变量：伴生文件先走、主库最后走。颠倒了就会出现"新主库配一份陌生 WAL"——
  // SQLite 唯一会静默读出错乱状态的组合。
  assert.ok(rels.indexOf(MAIN + '-wal') < rels.indexOf(MAIN),
    `主库的 -wal 必须排在 .db 之前（实得 wal@${rels.indexOf(MAIN + '-wal')}、db@${rels.indexOf(MAIN)}）`);
  assert.ok(rels.indexOf(MAIN + '-shm') < rels.indexOf(MAIN),
    `主库的 -shm 必须排在 .db 之前（实得 shm@${rels.indexOf(MAIN + '-shm')}、db@${rels.indexOf(MAIN)}）`);

  // 快照池是"正被换掉那个库"的快照：必须删，不是封存。
  const snap = plan.residue.find(e => e.rel === SNAPSHOTS);
  assert.strictEqual(snap.drop, true, '指向旧库的快照池必须标记为直接删除');
  const oldMain = plan.residue.find(e => e.rel === MAIN);
  assert.strictEqual(oldMain.drop, false, '旧主库必须封存而不是直接删');
});

// ── A④/A⑤ 落款判据 ─────────────────────────────────────────────────────────
check('R65-A④ 落款一致且主库在 → skip_same_origin（不反复重植）', () => {
  const dir = tempRoot('a4');
  const src = makeCorpus(path.join(dir, 'seed-db'), 4096, 128);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, MAIN), 'PLANTED');
  seed.writeSeedOrigin(dataDir, seed.bundledCorpusOrigin(src, '1.1.5'));

  const plan = planFor(src, dataDir);
  assert.strictEqual(plan.action, 'skip_same_origin',
    `落款一致时必须跳过，实得 ${plan.action}（否则每次启动都重植，测试中的数据会被反复冲掉）`);
});

check('R65-A⑤ 落款一致但主库被删 → 仍然 reseed（不得凭落款判"已植入"）', () => {
  const dir = tempRoot('a5');
  const src = makeCorpus(path.join(dir, 'seed-db'), 4096, 128);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  seed.writeSeedOrigin(dataDir, seed.bundledCorpusOrigin(src, '1.1.5'));
  // 夹具前提：落款在、库不在。
  assert.ok(fs.existsSync(path.join(dataDir, seed.SEED_ORIGIN_FILE_NAME)), '夹具前提：落款必须存在');
  assert.ok(!fs.existsSync(path.join(dataDir, MAIN)), '夹具前提：主库必须不存在');

  const plan = planFor(src, dataDir);
  assert.strictEqual(plan.action, 'reseed',
    `落款在、库不在时必须重植；判成 ${plan.action} 会让应用以空库启动`);
});

check('R65-A⑥ 落款损坏（非法 JSON）→ reseed，不抛错卡住启动', () => {
  const dir = tempRoot('a6');
  const src = makeCorpus(path.join(dir, 'seed-db'), 512, 0);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, seed.SEED_ORIGIN_FILE_NAME), '{ 这不是 JSON');
  assert.strictEqual(seed.readSeedOrigin(dataDir), null, '损坏落款必须读成 null');
  assert.strictEqual(planFor(src, dataDir).action, 'reseed', '损坏落款必须走重植');
});

check('R65-A⑦ 换一份语料（大小变了）→ reseed', () => {
  const dir = tempRoot('a7');
  const oldSrc = makeCorpus(path.join(dir, 'seed-old'), 1000, 100);
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));
  seed.writeSeedOrigin(dataDir, seed.bundledCorpusOrigin(oldSrc, '1.1.5'));
  const newSrc = makeCorpus(path.join(dir, 'seed-new'), 2000, 100);

  const plan = planFor(newSrc, dataDir);
  assert.strictEqual(plan.action, 'reseed', '语料换了必须重植');
  assert.ok(plan.stampedOrigin && plan.stampedOrigin.mainSize === 1000,
    '必须读到旧落款（否则本条测的不是"落款不符"这条路径）');
});

// ── A⑧/A⑨ 逃生阀 ───────────────────────────────────────────────────────────
check('R65-A⑧ 逃生阀开启且有残留 → skip_opt_out，理由须点明登录会报"用户名或密码错误"', () => {
  const dir = tempRoot('a8');
  const src = makeCorpus(path.join(dir, 'seed-db'), 777, 0);
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));
  const plan = planFor(src, dataDir, { keepExisting: true });
  assert.strictEqual(plan.action, 'skip_opt_out', `实得 ${plan.action}`);
  assert.ok(/用户名或密码错误/.test(plan.reason),
    `逃生阀的理由必须写明后果（现场唯一可见症状），实得：${plan.reason}`);
});

check('R65-A⑨ 逃生阀开启但机器是全新的 → 仍然 reseed（逃生阀只保护已有数据）', () => {
  const dir = tempRoot('a9');
  const src = makeCorpus(path.join(dir, 'seed-db'), 777, 0);
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  assert.strictEqual(planFor(src, dataDir, { keepExisting: true }).action, 'reseed',
    '全新机器上逃生阀不该阻止植入——没有任何数据需要保护');
});

// ── A⑩ 清理实跑 ────────────────────────────────────────────────────────────
check('R65-A⑩ 清理实跑：旧库进封存目录、快照池被删、ml/models 一并封存', () => {
  const dir = tempRoot('a10');
  const src = makeCorpus(path.join(dir, 'seed-db'), 333, 0);
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));
  const plan = planFor(src, dataDir);

  const superseded = seed.clearResidueForReseed(dataDir, plan.residue, silentLog, '2026-09-10T12:00:00.000Z');
  assert.ok(superseded && fs.existsSync(superseded), '必须产出封存目录');

  for (const gone of [MAIN, MAIN + '-wal', MAIN + '-shm', ARCHIVE, SNAPSHOTS]) {
    assert.ok(!fs.existsSync(path.join(dataDir, gone)), `${gone} 必须已从数据目录清走`);
  }
  assert.ok(!fs.existsSync(path.join(dataDir, 'ml', 'models')), 'ml/models 必须已清走');

  assert.strictEqual(fs.readFileSync(path.join(superseded, MAIN), 'utf8'), 'OLD-MAIN',
    '旧主库必须原样封存（可回查，不是直接销毁）');
  assert.ok(fs.existsSync(path.join(superseded, 'ml_models')), 'ml/models 必须封存为扁平名');
  assert.ok(!fs.existsSync(path.join(superseded, SNAPSHOTS)),
    '快照池是直接删、不封存（封存等于白占约 1 GB，且能把旧库整个复活）');
});

// ── A⑪ 回滚：清理中途失败必须整体退回，且不得先删不可回滚的东西 ─────────────
check('R65-A⑪ 清理中途失败 → 抛错、旧库全部原地完好、快照池仍在、封存目录已清掉', () => {
  const dir = tempRoot('a11');
  const src = makeCorpus(path.join(dir, 'seed-db'), 333, 0);
  const dataDir = makeUsedDataDir(path.join(dir, 'data'));
  const plan = planFor(src, dataDir);
  const nowIso = '2026-09-10T13:00:00.000Z';

  // 在 ml/models 的封存落点上预置一个**非空目录**，让那一步 rename 必失败。
  // ml/models 排在残留列表最后 → 前面几步已经搬走，正好逼出回滚路径。
  const collision = path.join(dataDir, seed.SUPERSEDED_DIR_PREFIX + nowIso.replace(/[:.]/g, '-'), 'ml_models');
  fs.mkdirSync(collision, { recursive: true });
  fs.writeFileSync(path.join(collision, 'occupied.txt'), 'BLOCK');

  let thrown = null;
  try {
    seed.clearResidueForReseed(dataDir, plan.residue, silentLog, nowIso);
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown, '清理失败必须抛错，让调用方放弃植入');
  assert.ok(/清理目标机残留失败/.test(thrown.message),
    `报错必须点明是清理阶段失败（否则调用方无从区分），实得：${thrown.message}`);

  // 已搬的必须全部退回原位——这是"绝不在半清理状态上植入新库"的实证。
  for (const back of [MAIN, MAIN + '-wal', MAIN + '-shm', ARCHIVE]) {
    assert.ok(fs.existsSync(path.join(dataDir, back)), `回滚后 ${back} 必须回到原位`);
  }
  assert.strictEqual(fs.readFileSync(path.join(dataDir, MAIN), 'utf8'), 'OLD-MAIN',
    '回滚后旧主库内容必须一字不差');

  // 先搬后删的实证：删是不可回滚的，失败时快照池必须还在。
  assert.ok(fs.existsSync(path.join(dataDir, SNAPSHOTS, 'snapshot-1.db')),
    '清理失败时快照池必须仍在——"删"必须排在所有"搬"成功之后');
  assert.ok(fs.existsSync(path.join(dataDir, 'ml', 'models', 'needle_coke', 'model.pkl')),
    '搬失败的 ml/models 必须仍在原位');
});

// ── A⑫ 封存目录轮转 ────────────────────────────────────────────────────────
check('R65-A⑫ 封存目录只留最近一份', () => {
  const dir = tempRoot('a12');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const names = [
    seed.SUPERSEDED_DIR_PREFIX + '2026-09-01T00-00-00-000Z',
    seed.SUPERSEDED_DIR_PREFIX + '2026-09-05T00-00-00-000Z',
    seed.SUPERSEDED_DIR_PREFIX + '2026-09-10T00-00-00-000Z',
  ];
  for (const n of names) {
    fs.mkdirSync(path.join(dataDir, n), { recursive: true });
    fs.writeFileSync(path.join(dataDir, n, 'x'), 'x');
  }
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });   // 无关目录不得被误伤

  seed.pruneSupersededDirs(dataDir, silentLog);

  assert.ok(fs.existsSync(path.join(dataDir, names[2])), '最近一份封存目录必须保留');
  assert.ok(!fs.existsSync(path.join(dataDir, names[0])), '更早的封存目录必须清掉');
  assert.ok(!fs.existsSync(path.join(dataDir, names[1])), '更早的封存目录必须清掉');
  assert.ok(fs.existsSync(path.join(dataDir, 'logs')), '轮转不得误伤无关目录');
  assert.strictEqual(seed.SUPERSEDED_KEEP, 1, '保留份数是判据的一部分，改动须同步本断言');
});

// ── A⑬ 出包错误必须炸，不能静默当成干净包 ──────────────────────────────────
check('R65-A⑬ 带了 seed-db 目录却缺主库 → origin=null 且理由点名缺失文件', () => {
  const dir = tempRoot('a13');
  const src = path.join(dir, 'seed-db');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'readme.txt'), 'no db here');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const plan = planFor(src, dataDir);
  assert.strictEqual(plan.origin, null, '缺主库时不得编出一个落款');
  assert.notStrictEqual(plan.action, 'skip_no_corpus',
    '缺主库是出包错误，不能被当成"这是干净包"静默放过');
  assert.ok(plan.reason.includes(MAIN), `理由必须点名缺失的文件，实得：${plan.reason}`);
});

console.log(`\nTC66-R65-SEED-RESEED：${passed.length} 通过 / ${failed.length} 失败`);
for (const name of passed) console.log(`  ✓ ${name}`);
if (failed.length > 0) {
  console.error('\n失败项：');
  for (const line of failed) console.error(`  ✗ ${line}`);
  process.exit(1);
}
