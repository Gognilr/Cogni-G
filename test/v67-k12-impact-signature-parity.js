'use strict';

/*
 * V6.7 K12 · 影响预览与发布的签名口径一致性门（TC67-K12-IMPACT-SIGNATURE-PARITY）
 *
 * ── 这是一个"发布被自己的预览拒掉"的死锁 ─────────────────────────────────
 * `registerGovernance` 在发布时会用提交的 mappings **重算一次** `impact_scope_sha256`，
 * 与渲染层预览时拿到的那个逐位比对，不等就报
 * 「影响预览已变化，请刷新影响范围后重新审批」。设计是对的：防的是"预览完又改了内容"。
 *
 * 但两条路径的归一化**不一样**：
 *   · 预览（`mapping-revision-service.previewRevisionImpact`）不带 I3 策略字段；
 *   · 发布（`source-profile-service.publishMappingRevision`）带 `authority_rank`/`substitution_order`；
 *   · 库里读出的 `before` 也带这两列。
 * 而 `mappingSignature` 原先按**单侧**是否携带这两个字段决定签名形状 ⇒
 * 同一条**完全没变**的映射，预览侧 5 字段 vs 7 字段判"变了"、发布侧 7 vs 7 判"没变"
 * ⇒ `changed_raw_tags` 一边多一边少 ⇒ 哈希必不同 ⇒ **发布永远失败，刷新多少次都没用**
 * （分歧不在数据，在算法）。
 *
 * 首客验收实测：20 条待发布映射里有 2 条（`CI-3001`/`CI-3002`，字段在字典里单位为空、
 * 前后都是 null）恰好没变，发布就死锁。此前没暴露是因为**首次**发布时 `prior` 为空、
 * 两侧都判"全部新增"恰好一致；只有"以当前版本为基础增量编辑"才会出现未变化行，
 * 而那条路是 K10 才补上的——**K10 暴露了它，不是引入了它**。
 *
 * ── 本门守什么 ───────────────────────────────────────────────────────────
 * 不守"某个函数长什么样"，守**同一批映射经两条路径的归一化后，算出的 impact 哈希必须相等**。
 * 只要将来有人在任一侧加/减一个参与签名的字段而没同步另一侧，这条就红。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const { MappingRevisionRepository, normalizeMappingRawTag } =
  require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));



const DDL = `
  CREATE TABLE source_profiles (
    profile_id TEXT NOT NULL, version INTEGER NOT NULL, process_code TEXT NOT NULL,
    current_mapping_revision INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
    PRIMARY KEY(profile_id, version)
  );
  CREATE TABLE source_profile_mapping_revisions (
    profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL, mapping_revision INTEGER NOT NULL,
    status TEXT NOT NULL, snapshot_sha256 TEXT,
    PRIMARY KEY(profile_id, profile_version, mapping_revision)
  );
  CREATE TABLE source_profile_mappings (
    mapping_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL, process_code TEXT NOT NULL,
    raw_tag TEXT NOT NULL, raw_tag_normalized TEXT NOT NULL, field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL, offset_value REAL NOT NULL,
    source_unit TEXT, target_unit TEXT, legacy_mapping_id INTEGER,
    authority_rank INTEGER NOT NULL DEFAULT 1000, substitution_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
  );
  CREATE TABLE historian_import_mapping_receipts (
    batch_id INTEGER PRIMARY KEY, profile_id TEXT, profile_version INTEGER, mapping_plan_json TEXT NOT NULL
  );
  -- assertSchema 要求的其余表：本门只用 previewImpact，这些表只需存在。
  CREATE TABLE source_mapping_revision_governance (id INTEGER PRIMARY KEY);
  CREATE TABLE historian_import_batches (id INTEGER PRIMARY KEY);
  CREATE TABLE historian_mapping_backfill_operations (id INTEGER PRIMARY KEY);
  CREATE TABLE historian_mapping_exceptions (id INTEGER PRIMARY KEY);
  CREATE TABLE historian_unmapped_rows (id INTEGER PRIMARY KEY);
  CREATE TABLE historian_samples (id INTEGER PRIMARY KEY);
  CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, unit TEXT);
  CREATE TABLE cp_graph_nodes (node_id TEXT PRIMARY KEY, process_code TEXT);
  CREATE TABLE cp_graph_node_metrics (id INTEGER PRIMARY KEY, node_id TEXT, field_code TEXT);
`;

const PROFILE = '33333333-3333-4333-8333-333333333333';

/** 建一个"当前版本已有 3 条映射"的库，其中 2 条待发布集里原样不动。 */
function harness() {
  const db = new Database(':memory:');
  db.exec(DDL);
  db.prepare(`INSERT INTO source_profiles(profile_id,version,process_code,current_mapping_revision,status)
    VALUES (?,1,'PROC-A',1,'approved')`).run(PROFILE);
  db.prepare(`INSERT INTO source_profile_mapping_revisions(profile_id,profile_version,mapping_revision,status)
    VALUES (?,1,1,'approved')`).run(PROFILE);
  const rows = [
    // 单位为空的两条——现场那 CI-3001/CI-3002 的形态，提交时原样不动
    { tag: 'CI-3001', field: 'ratio_a', su: null, tu: null },
    { tag: 'CI-3002', field: 'ratio_b', su: null, tu: null },
    // 一条会被改动（补单位）
    { tag: 'TI-1001', field: 'temp_a', su: null, tu: null },
  ];
  rows.forEach((r, i) => {
    db.prepare(`INSERT INTO source_profile_mappings
      (mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,raw_tag_normalized,
       field_code,scale_factor,offset_value,source_unit,target_unit,legacy_mapping_id,authority_rank,substitution_order)
      VALUES (?,?,1,1,'PROC-A',?,?,?,1,0,?,?,NULL,1000,0)`).run(
      'm' + i, PROFILE, r.tag, normalizeMappingRawTag(r.tag), r.field, r.su, r.tu);
  });
  return { db, repo: new MappingRevisionRepository(db) };
}

/** 提交集：两条原样不动 + 一条补了单位。 */
const PROPOSED = [
  { raw_tag: 'CI-3001', field_code: 'ratio_a', scale_factor: 1, offset_value: 0, source_unit: null, target_unit: null, legacy_mapping_id: null },
  { raw_tag: 'CI-3002', field_code: 'ratio_b', scale_factor: 1, offset_value: 0, source_unit: null, target_unit: null, legacy_mapping_id: null },
  { raw_tag: 'TI-1001', field_code: 'temp_a', scale_factor: 1, offset_value: 0, source_unit: '℃', target_unit: '℃', legacy_mapping_id: null },
];

/** 预览路径的归一化（与 mapping-revision-service 逐字一致）。 */
const previewShape = PROPOSED.map(m => ({
  raw_tag: m.raw_tag,
  raw_tag_normalized: normalizeMappingRawTag(m.raw_tag),
  field_code: m.field_code,
  scale_factor: m.scale_factor ?? 1,
  offset_value: m.offset_value ?? 0,
  source_unit: m.source_unit ?? null,
  target_unit: m.target_unit ?? null,
  legacy_mapping_id: m.legacy_mapping_id ?? null,
})).sort((a, b) => a.raw_tag_normalized.localeCompare(b.raw_tag_normalized));

/** 发布路径的归一化（与 source-profile-service 逐字一致）。 */
const publishShape = PROPOSED.map(m => ({
  ...m,
  scale_factor: m.scale_factor ?? 1,
  offset_value: m.offset_value ?? 0,
  raw_tag_normalized: normalizeMappingRawTag(m.raw_tag),
  source_unit: m.source_unit ?? null,
  target_unit: m.target_unit ?? null,
  legacy_mapping_id: m.legacy_mapping_id ?? null,
  authority_rank: 1000,
  substitution_order: 0,
}));

function impact(repo, proposed) {
  return repo.previewImpact({
    profile_id: PROFILE,
    profile_version: 1,
    expected_mapping_revision: 1,
    proposed_mappings: proposed,
  });
}

// K12-1 两条路径算出的 impact_scope_sha256 必须相等——这是发布能否成功的直接条件。
{
  const h = harness();
  const a = impact(h.repo, previewShape);
  const b = impact(h.repo, publishShape);
  assert.strictEqual(a.impact_scope_sha256, b.impact_scope_sha256,
    'K12-1：预览与发布算出的影响哈希不一致 ⇒ 发布会被自己的预览拒掉，'
    + `且刷新多少次都没用（预览 changed=${a.impact_scope.changed_raw_tags.length}，`
    + `发布 changed=${b.impact_scope.changed_raw_tags.length}）`);
  h.db.close();
  ok();
}

// K12-2 "没变"必须真的判为没变——否则每次增量编辑都会挂上无关位号的影响面。
{
  const h = harness();
  const a = impact(h.repo, previewShape);
  assert.deepStrictEqual(a.impact_scope.changed_raw_tags, ['TI-1001'],
    `K12-2：只有补了单位的那条应判为变化，实际为 ${JSON.stringify(a.impact_scope.changed_raw_tags)}`);
  h.db.close();
  ok();
}

// K12-3 真变了的必须判为变——别把门修成"永远说没变"。
{
  const h = harness();
  const changedAll = publishShape.map(m => ({ ...m, scale_factor: 2 }));
  const a = impact(h.repo, changedAll);
  assert.strictEqual(a.impact_scope.changed_raw_tags.length, 3,
    'K12-3：三条都改了缩放系数，必须三条都判为变化');
  h.db.close();
  ok();
}

// K12-4 策略字段本身的变化不得被吞掉（I3 的原意：只改来源优先级也要触发失效传播）。
{
  const h = harness();
  const policyChanged = publishShape.map(m => ({ ...m, authority_rank: 500 }));
  const a = impact(h.repo, policyChanged);
  assert.strictEqual(a.impact_scope.changed_raw_tags.length, 3,
    'K12-4：authority_rank 改了必须判为变化，否则只改来源优先级不会触发下游失效');
  h.db.close();
  ok();
}

// K12-5 一致性必须对**各种取值形态**都成立，不能只在某一组数据上碰巧相等。
//
// 刻意不去静态比对"两侧归一化写了哪些字段"：发布侧用 `{...mapping}` 展开，
// 字段名根本不出现在源码里，那种比法会把"写法不同"误报成"语义不同"——
// 守实现不守能力。这里改为遍历会影响签名的每一维，逐组要求两条路径同哈希。
{
  const variants = [
    { label: '原样不动', patch: {} },
    { label: '改缩放', patch: { scale_factor: 2.5 } },
    { label: '改偏移', patch: { offset_value: -3 } },
    { label: '补源单位', patch: { source_unit: 'kPa' } },
    { label: '补目标单位', patch: { target_unit: 'kPa' } },
    { label: '改权威顺序', patch: { authority_rank: 500 } },
    { label: '改替代顺序', patch: { substitution_order: 2 } },
    { label: '换目标字段', patch: { field_code: 'temp_a' } },
    { label: '挂旧映射ID', patch: { legacy_mapping_id: 42 } },
  ];
  // 关键：两侧的取值**不是我手抄的**，而是把同一份输入分别交给两条路径**真实的 schema**
  // 去解析。手抄两份归一化只能证明"我抄得一样"；用真 schema 才能在将来某一侧改了
  // 默认值或漏收字段时真的变红。
  const { PreviewMappingRevisionImpactSchema } =
    require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
  const { SourceMappingEntrySchema } =
    require(path.join(root, 'dist', 'services', 'source-profile-service'));

  for (const variant of variants) {
    const h = harness();
    const base = PROPOSED.map(m => ({ ...m, ...variant.patch }));

    // 预览 schema 是 .strict()：发布侧接受的字段它若不收，这里就会抛 ZodError。
    // 包一层，让红在有名有姓的断言上，而不是一句裸 unrecognized_keys。
    let previewParsed;
    try {
      previewParsed = PreviewMappingRevisionImpactSchema.parse({
        profile_id: PROFILE,
        profile_version: 1,
        expected_mapping_revision: 1,
        proposed_mappings: base,
      }).proposed_mappings;
    } catch (error) {
      assert.fail(`K12-5：「${variant.label}」的输入被预览 schema 拒了（${(error && error.message || '').split('\n')[0]}）`
        + '——发布侧接受的字段，预览侧必须也接受，否则调用方如实传值时预览根本跑不起来');
    }
    const publishParsed = base.map(m => SourceMappingEntrySchema.parse(m));

    const withKey = list => list.map(m => ({
      ...m,
      raw_tag_normalized: normalizeMappingRawTag(m.raw_tag),
      source_unit: m.source_unit ?? null,
      target_unit: m.target_unit ?? null,
      legacy_mapping_id: m.legacy_mapping_id ?? null,
    }));

    const a = impact(h.repo, withKey(previewParsed));
    const b = impact(h.repo, withKey(publishParsed));
    assert.strictEqual(a.impact_scope_sha256, b.impact_scope_sha256,
      `K12-5：「${variant.label}」这一形态下两条路径哈希不一致 `
      + `(预览 changed=${a.impact_scope.changed_raw_tags.length}，发布 changed=${b.impact_scope.changed_raw_tags.length})`);
    h.db.close();
  }
  ok();
}

// K12-5b 预览 schema 是 .strict() 的：它必须**接受**发布侧允许的每一个字段，
//        否则调用方一旦如实带上 I3 策略字段，预览会被 schema 直接拒。
{
  const { PreviewMappingRevisionImpactSchema } =
    require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
  const full = {
    raw_tag: 'TI-9', field_code: 'temp_a', scale_factor: 2, offset_value: 1,
    source_unit: 'C', target_unit: 'C', legacy_mapping_id: 7,
    authority_rank: 500, substitution_order: 3,
  };
  const parsed = PreviewMappingRevisionImpactSchema.parse({
    profile_id: PROFILE, profile_version: 1, expected_mapping_revision: 1, proposed_mappings: [full],
  }).proposed_mappings[0];
  for (const key of Object.keys(full)) {
    assert.strictEqual(parsed[key], full[key],
      `K12-5b：预览 schema 丢失或改写了字段 ${key}——发布侧接受它，预览侧就必须原样收下`);
  }
  ok();
}

// K12-6 老库（v75 之前，表上**根本没有**这两列）必须保持旧的 5 字段签名形状。
//       注意不能用 UPDATE ... = NULL 来模拟：列上是 NOT NULL，写不进去；
//       真正的老库形态是**列不存在**，读出来的对象里这两个键是 undefined。
{
  const db = new Database(':memory:');
  db.exec(DDL.replace(
    '    authority_rank INTEGER NOT NULL DEFAULT 1000, substitution_order INTEGER NOT NULL DEFAULT 0,\n', ''));
  db.prepare(`INSERT INTO source_profiles(profile_id,version,process_code,current_mapping_revision,status)
    VALUES (?,1,'PROC-A',1,'approved')`).run(PROFILE);
  db.prepare(`INSERT INTO source_profile_mapping_revisions(profile_id,profile_version,mapping_revision,status)
    VALUES (?,1,1,'approved')`).run(PROFILE);
  [['CI-3001', 'ratio_a'], ['CI-3002', 'ratio_b'], ['TI-1001', 'temp_a']].forEach((r, i) => {
    db.prepare(`INSERT INTO source_profile_mappings
      (mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,raw_tag_normalized,
       field_code,scale_factor,offset_value,source_unit,target_unit,legacy_mapping_id)
      VALUES (?,?,1,1,'PROC-A',?,?,?,1,0,NULL,NULL,NULL)`).run(
      'm' + i, PROFILE, r[0], normalizeMappingRawTag(r[0]), r[1]);
  });
  const repo = new MappingRevisionRepository(db);
  // 提交集也不带策略字段——这是老调用方的形态
  const legacyProposed = PROPOSED.map(m => ({
    raw_tag: m.raw_tag,
    raw_tag_normalized: normalizeMappingRawTag(m.raw_tag),
    field_code: m.field_code,
    scale_factor: m.scale_factor,
    offset_value: m.offset_value,
    source_unit: m.source_unit,
    target_unit: m.target_unit,
    legacy_mapping_id: m.legacy_mapping_id,
  }));
  const legacyPrior = repo.previewImpact({
    profile_id: PROFILE, profile_version: 1, expected_mapping_revision: 1,
    proposed_mappings: legacyProposed,
  });
  assert.deepStrictEqual(legacyPrior.impact_scope.changed_raw_tags, ['TI-1001'],
    'K12-6：两侧都不带策略字段时，未变化的行仍必须判为未变化（旧 hash 形状要保住）'
    + `，实际为 ${JSON.stringify(legacyPrior.impact_scope.changed_raw_tags)}`);
  db.close();
  ok();
}

console.log(`TC67-K12 通过：${passed}/7`);
