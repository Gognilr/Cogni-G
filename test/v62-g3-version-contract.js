'use strict';
/**
 * V6.2 G3 · 版本与哈希契约 — 门 TC62-VERSION
 *
 *   TC62-VERSION-001～010  规范化与哈希：同内容同哈希、键序无关、非有限数/undefined 拒绝、
 *                          -0 归一、数组洞不静默补 null、Python 镜像安全子集
 *   TC62-VERSION-011～016  种类 DAG：无环、拓扑序、未声明依赖拒绝、未实现种类拒绝、作用域必填
 *   TC62-VERSION-017～024  版本身份与不可变性：幂等注册、uid 三段自洽、
 *                          触发器拒绝改内容/回 ACTIVE/降级 REVOKED
 *   TC62-VERSION-025～031  失效传播：STALE/REVOKED 定向传播、SUPERSEDED 不传播、
 *                          预览=执行、复现与新决策两种判据分离、审计哈希
 *   TC62-VERSION-032～037  锚计算与清单接入：图谱/语义/单位/约束锚随内容变、
 *                          清单三列不再恒 NULL、迁移正反与最小库自足
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };
const throwsCode = (fn, code, label) => {
  let error = null;
  try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${label}: 期望抛错但没有`);
  assert.strictEqual(error.code, code, `${label}: 期望错误码 ${code}，实际 ${error.code}（${error.message}）`);
};

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62g3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'v62g3.db'));
    const db = database.getDatabase();

    const hash = require(path.join(ROOT, 'dist/shared/contracts/canonical-hash'));
    const contract = require(path.join(ROOT, 'dist/shared/contracts/artifact-version'));
    const svcModule = require(path.join(ROOT, 'dist/services/artifact-version-service'));
    const svc = svcModule.artifactVersionService;
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const graph = require(path.join(ROOT, 'dist/repositories/graph-repository')).graphRepository;

    // ══ 组 1：规范化与哈希 ═════════════════════════════════════════════════
    console.log('\n── TC62-VERSION 规范化与哈希 ──');

    assert.strictEqual(
      hash.contentSha256({ b: 1, a: { d: 2, c: 3 } }),
      hash.contentSha256({ a: { c: 3, d: 2 }, b: 1 }),
      'TC62-VERSION-001: 键顺序不得影响哈希');
    ok('TC62-VERSION-001 同内容不同键序 → 同哈希');

    // 这正是全仓 49 处裸 JSON.stringify 的失效模式：同一逻辑内容换个书写分支就换哈希。
    assert.notStrictEqual(
      JSON.stringify({ b: 1, a: 2 }), JSON.stringify({ a: 2, b: 1 }),
      'TC62-VERSION-002: 前提校验——裸 JSON.stringify 确实依赖键序');
    ok('TC62-VERSION-002 裸 JSON.stringify 的键序依赖（问题前提成立）');

    assert.notStrictEqual(
      hash.contentSha256({ a: [1, 2] }), hash.contentSha256({ a: [2, 1] }),
      'TC62-VERSION-003: 数组顺序是语义，不得被排序抹掉');
    ok('TC62-VERSION-003 数组顺序参与哈希');

    throwsCode(() => hash.contentSha256({ v: NaN }),
      hash.CANONICAL_HASH_CODES.NON_FINITE_NUMBER, 'TC62-VERSION-004');
    throwsCode(() => hash.contentSha256({ v: Infinity }),
      hash.CANONICAL_HASH_CODES.NON_FINITE_NUMBER, 'TC62-VERSION-004');
    // 反向证明问题真实存在：JSON.stringify 把三个不同的值折叠成同一字节串。
    assert.strictEqual(JSON.stringify({ v: NaN }), JSON.stringify({ v: Infinity }),
      'TC62-VERSION-004: 前提校验——JSON.stringify 确实把 NaN 与 Infinity 折叠');
    assert.strictEqual(JSON.stringify({ v: NaN }), JSON.stringify({ v: null }),
      'TC62-VERSION-004: 前提校验——NaN 与 null 也被折叠');
    ok('TC62-VERSION-004 非有限数拒绝（不重演 JSON.stringify 的静默折叠）');

    throwsCode(() => hash.contentSha256([1, undefined, 3]),
      hash.CANONICAL_HASH_CODES.ARRAY_HOLE, 'TC62-VERSION-005');
    // eslint-disable-next-line no-sparse-arrays
    throwsCode(() => hash.contentSha256([1, , 3]),
      hash.CANONICAL_HASH_CODES.ARRAY_HOLE, 'TC62-VERSION-005');
    assert.strictEqual(JSON.stringify([1, undefined, 3]), JSON.stringify([1, null, 3]),
      'TC62-VERSION-005: 前提校验——数组洞确实被静默补成 null');
    ok('TC62-VERSION-005 数组洞拒绝（"缺值"不得与"值为 null"合并）');

    assert.strictEqual(hash.contentSha256({ a: 1 }), hash.contentSha256({ a: 1, b: undefined }),
      'TC62-VERSION-006: 对象属性为 undefined 按 JSON 数据模型剔除');
    ok('TC62-VERSION-006 对象 undefined 属性剔除（与数组洞的处理刻意不同）');

    assert.strictEqual(hash.contentSha256({ v: -0 }), hash.contentSha256({ v: 0 }),
      'TC62-VERSION-007: -0 必须归一为 0');
    ok('TC62-VERSION-007 负零归一');

    throwsCode(() => hash.contentSha256({ d: new Date(0) }),
      hash.CANONICAL_HASH_CODES.NON_PLAIN_OBJECT, 'TC62-VERSION-008');
    throwsCode(() => hash.contentSha256({ m: new Map() }),
      hash.CANONICAL_HASH_CODES.NON_PLAIN_OBJECT, 'TC62-VERSION-008');
    throwsCode(() => hash.contentSha256({ n: 1n }),
      hash.CANONICAL_HASH_CODES.UNSUPPORTED_TYPE, 'TC62-VERSION-008');
    ok('TC62-VERSION-008 Date/Map/BigInt 拒绝（不替调用方选一种隐式表示）');

    const cyclic = { a: 1 }; cyclic.self = cyclic;
    throwsCode(() => hash.contentSha256(cyclic),
      hash.CANONICAL_HASH_CODES.CIRCULAR_REFERENCE, 'TC62-VERSION-009');
    ok('TC62-VERSION-009 循环引用拒绝');

    assert.ok(hash.isHashRef(hash.contentHashRef({ a: 1 })), 'TC62-VERSION-010: 引用形态合法');
    assert.strictEqual(hash.contentHashRef({ a: 1 }), `sha256:${hash.contentSha256({ a: 1 })}`,
      'TC62-VERSION-010: 引用 = 前缀 + 裸摘要');
    assert.ok(hash.verifyContentHash({ a: 1 }, hash.contentHashRef({ a: 1 })), 'TC62-VERSION-010: 校验通过');
    assert.ok(!hash.verifyContentHash({ a: 2 }, hash.contentHashRef({ a: 1 })), 'TC62-VERSION-010: 内容变则校验失败');
    ok('TC62-VERSION-010 哈希引用格式与内容校验');

    // Python 镜像安全子集：三条真实分歧各一个反例
    hash.assertPythonMirrorSafe({ a: 'x', b: 1.5, c: [true, null] });
    throwsCode(() => hash.assertPythonMirrorSafe({ v: 1e-7 }),
      hash.CANONICAL_HASH_CODES.PYTHON_MIRROR_UNSAFE, 'TC62-VERSION-011');
    throwsCode(() => hash.assertPythonMirrorSafe({ v: 1e21 }),
      hash.CANONICAL_HASH_CODES.PYTHON_MIRROR_UNSAFE, 'TC62-VERSION-011');
    throwsCode(() => hash.assertPythonMirrorSafe({ '\u{1F600}': 1 }),
      hash.CANONICAL_HASH_CODES.PYTHON_MIRROR_UNSAFE, 'TC62-VERSION-011');
    ok('TC62-VERSION-011 Python 镜像安全子集（指数记法 / 星芒面字符）');

    // ══ 组 2：种类 DAG ═════════════════════════════════════════════════════
    console.log('\n── TC62-VERSION 种类 DAG ──');

    assert.strictEqual(contract.findKindCycle(), null, 'TC62-VERSION-012: 种类图必须无环');
    ok('TC62-VERSION-012 种类 DAG 无环（失效传播可终止的结构前提）');

    const topo = contract.topologicalKinds();
    assert.strictEqual(topo.length, contract.ARTIFACT_KINDS.length, 'TC62-VERSION-013: 拓扑序覆盖全部种类');
    for (const kind of topo) {
      for (const up of contract.upstreamKinds(kind)) {
        assert.ok(topo.indexOf(up) < topo.indexOf(kind), `TC62-VERSION-013: ${up} 必须排在 ${kind} 之前`);
      }
    }
    ok('TC62-VERSION-013 拓扑序上游在前');

    assert.ok(contract.downstreamKinds('GRAPH_REVISION').includes('EVIDENCE_SNAPSHOT'),
      'TC62-VERSION-014: 图谱版本的下游含证据快照');
    assert.ok(contract.downstreamKinds('GRAPH_REVISION').includes('COMPILER_MANIFEST'),
      'TC62-VERSION-014: 清单直连图谱版本（C1 快照另行钉住根锚）');
    assert.ok(!contract.isDeclaredDependency('GRAPH_REVISION', 'DECISION_RECEIPT'),
      'TC62-VERSION-014: 反向依赖不成立');
    ok('TC62-VERSION-014 上下游关系与反向不成立');

    assert.strictEqual(contract.propagateStatus('REVOKED'), 'REVOKED', 'TC62-VERSION-015: 撤销无边级豁免');
    assert.strictEqual(contract.propagateStatus('STALE'), 'STALE', 'TC62-VERSION-015: 过期照传');
    assert.ok(contract.blocksNewDecisions('STALE') && contract.blocksNewDecisions('REVOKED'),
      'TC62-VERSION-015: STALE/REVOKED 均禁止作为新决策依据');
    assert.ok(!contract.blocksNewDecisions('SUPERSEDED'), 'TC62-VERSION-015: SUPERSEDED 不是失效');
    assert.ok(contract.blocksReplay('REVOKED') && !contract.blocksReplay('STALE'),
      'TC62-VERSION-015: 只有撤销毁掉复现价值');
    ok('TC62-VERSION-015 两种判据分离：可否作新决策 vs 可否复现');

    assert.ok(!contract.canTransition('REVOKED', 'STALE'), 'TC62-VERSION-016: REVOKED 是终态');
    assert.ok(!contract.canTransition('STALE', 'ACTIVE'), 'TC62-VERSION-016: 不得回到 ACTIVE');
    assert.ok(contract.canTransition('ACTIVE', 'STALE') && contract.canTransition('STALE', 'REVOKED'),
      'TC62-VERSION-016: 合法跃迁放行');
    ok('TC62-VERSION-016 状态跃迁单调');

    // ══ 组 3：版本身份与不可变性 ═════════════════════════════════════════
    console.log('\n── TC62-VERSION 版本身份与不可变性 ──');

    const uidA = svc.register({ kind: 'UNIT_SET', content: { k: 1 }, createdBy: 'tester' }, db);
    const uidA2 = svc.register({ kind: 'UNIT_SET', content: { k: 1 }, createdBy: 'someone-else' }, db);
    assert.strictEqual(uidA, uidA2, 'TC62-VERSION-017: 同内容同作用域必须幂等');
    assert.strictEqual(svc.get(uidA, db).created_by, 'tester', 'TC62-VERSION-017: 重复注册不改写既有行');
    ok('TC62-VERSION-017 幂等注册，不改写既有行');

    const parsedA = contract.parseArtifactUid(uidA);
    assert.strictEqual(parsedA.kind, 'UNIT_SET', 'TC62-VERSION-018: uid 含种类');
    assert.strictEqual(parsedA.scopeKey, contract.GLOBAL_SCOPE_KEY, 'TC62-VERSION-018: 全局作用域');
    assert.strictEqual(parsedA.sha256, hash.contentSha256({ k: 1 }), 'TC62-VERSION-018: uid 含内容哈希');
    ok('TC62-VERSION-018 uid 三段自洽（身份由内容推导，非自增主键）');

    throwsCode(() => svc.register({ kind: 'GRAPH_REVISION', content: {}, createdBy: 't' }, db),
      contract.ARTIFACT_VERSION_CODES.SCOPE_REQUIRED, 'TC62-VERSION-019');
    ok('TC62-VERSION-019 按工艺分版本的种类必须给 scopeKey');

    const mechanismUid = svc.register({ kind: 'MECHANISM_SCHEMA', content: { contract: 'mechanism_schema.v1', fragments: [] }, createdBy: 't' }, db);
    assert.strictEqual(svc.get(mechanismUid, db).status, 'ACTIVE', 'TC62-VERSION-020: H1 交付后机理规范可登记');
    throwsCode(() => svc.register({ kind: 'DECISION_RECEIPT', content: {}, createdBy: 't' }, db),
      contract.ARTIFACT_VERSION_CODES.KIND_NOT_IMPLEMENTED, 'TC62-VERSION-020');
    ok('TC62-VERSION-020 H1 机理规范已可登记，未交付的决策收据仍拒绝注册');

    const graphUid = svc.register({ kind: 'GRAPH_REVISION', scopeKey: 'G3P', content: { n: [1] }, createdBy: 'tester' }, db);
    throwsCode(() => svc.register({
      kind: 'UNIT_SET', content: { k: 2 }, createdBy: 't', upstream: [graphUid],
    }, db), contract.ARTIFACT_VERSION_CODES.UNDECLARED_DEPENDENCY, 'TC62-VERSION-021');
    ok('TC62-VERSION-021 未声明的依赖边拒绝（保住传播的终止性证明）');

    // 触发器：绕过服务层的裸 SQL 也改不动身份与内容
    assert.throws(
      () => db.prepare('UPDATE artifact_versions SET content_sha256=? WHERE artifact_uid=?')
        .run('f'.repeat(64), uidA),
      /不可变|constraint/i, 'TC62-VERSION-022: 裸 SQL 改内容摘要必须被拒');
    assert.throws(
      () => db.prepare('UPDATE artifact_versions SET content_json=? WHERE artifact_uid=?').run('{"k":9}', uidA),
      /不可变/, 'TC62-VERSION-022: 裸 SQL 改内容必须被拒');
    ok('TC62-VERSION-022 内容不可变触发器（绕过服务层同样拦）');

    db.prepare("UPDATE artifact_versions SET status='STALE' WHERE artifact_uid=?").run(uidA);
    assert.throws(
      () => db.prepare("UPDATE artifact_versions SET status='ACTIVE' WHERE artifact_uid=?").run(uidA),
      /不得回到 ACTIVE/, 'TC62-VERSION-023: 不得复活');
    db.prepare("UPDATE artifact_versions SET status='REVOKED' WHERE artifact_uid=?").run(uidA);
    assert.throws(
      () => db.prepare("UPDATE artifact_versions SET status='STALE' WHERE artifact_uid=?").run(uidA),
      /终态/, 'TC62-VERSION-023: REVOKED 不得降级');
    ok('TC62-VERSION-023 状态单调触发器（不复活、不降级）');

    assert.throws(
      () => db.prepare(`INSERT INTO artifact_versions
        (artifact_uid,kind,scope_key,content_sha256,created_by,created_at)
        VALUES ('BOGUS','UNIT_SET','GLOBAL',?, 'x','now')`).run('a'.repeat(64)),
      /CHECK/i, 'TC62-VERSION-024: uid 与三段不符必须被 CHECK 拒');
    ok('TC62-VERSION-024 uid 派生等式由 CHECK 钉死');

    // ══ 组 4：失效传播 ═════════════════════════════════════════════════════
    console.log('\n── TC62-VERSION 失效传播 ──');

    const PC = 'G3PROP';
    const gUid = svc.register({ kind: 'GRAPH_REVISION', scopeKey: PC, content: { rev: 1 }, createdBy: 'tester' }, db);
    const sUid = svc.register({ kind: 'FIELD_SEMANTIC_SET', scopeKey: PC, content: { rev: 1 }, createdBy: 'tester' }, db);
    const uUid = svc.register({ kind: 'UNIT_SET', content: { rev: 'prop' }, createdBy: 'tester' }, db);
    const cUid = svc.register({ kind: 'CONSTRAINT_SET', scopeKey: PC, content: { rev: 1 }, createdBy: 'tester' }, db);
    const mUid = svc.register({
      kind: 'COMPILER_MANIFEST', scopeKey: PC, content: { run: 1 }, createdBy: 'tester',
      upstream: [gUid, sUid, uUid, cUid],
    }, db);
    // 另一条互不相干的线：证明传播是定向的，不是按作用域连坐
    const otherG = svc.register({ kind: 'GRAPH_REVISION', scopeKey: PC, content: { rev: 'other' }, createdBy: 'tester' }, db);
    const otherM = svc.register({
      kind: 'COMPILER_MANIFEST', scopeKey: PC, content: { run: 'other' }, createdBy: 'tester',
      upstream: [otherG],
    }, db);

    const preview = svc.previewInvalidation(gUid, db);
    assert.deepStrictEqual(preview.affected_uids, [mUid], 'TC62-VERSION-025: 预览只含真实下游');
    ok('TC62-VERSION-025 影响面预览定向（不按作用域连坐）');

    const run = svc.propagate({ rootUid: gUid, targetStatus: 'STALE', reason: '图谱新增一条物料边', actor: 'tester' }, db);
    assert.deepStrictEqual(run.impact.affected_uids, preview.affected_uids,
      'TC62-VERSION-026: 预览与执行必须同源（不得"预览说 1 条、执行改 3 条"）');
    assert.strictEqual(svc.get(mUid, db).status, 'STALE', 'TC62-VERSION-026: 下游清单转 STALE');
    assert.strictEqual(svc.get(gUid, db).status, 'STALE', 'TC62-VERSION-026: 根工件自身也标记');
    assert.strictEqual(svc.get(otherM, db).status, 'ACTIVE', 'TC62-VERSION-026: 无关清单不受影响');
    assert.strictEqual(svc.get(cUid, db).status, 'ACTIVE', 'TC62-VERSION-026: 同为上游的约束集不受影响');
    ok('TC62-VERSION-026 STALE 沿边传播，预览=执行，旁支不连坐');

    // 复现 vs 新决策：STALE 上游仍可复现
    const pinsAfterStale = svc.verifyPins(mUid, db);
    assert.ok(pinsAfterStale.ok, 'TC62-VERSION-027: 上游 STALE 时历史结论仍可复现');
    ok('TC62-VERSION-027 STALE 不毁复现价值');

    const revokeRun = svc.propagate({ rootUid: sUid, targetStatus: 'REVOKED', reason: '映射被推翻', actor: 'tester', trigger: 'MAPPING_REVOKED' }, db);
    assert.strictEqual(svc.get(mUid, db).status, 'REVOKED', 'TC62-VERSION-028: 撤销覆盖 STALE');
    const pinsAfterRevoke = svc.verifyPins(mUid, db);
    assert.ok(!pinsAfterRevoke.ok, 'TC62-VERSION-028: 上游撤销后复现校验必须失败');
    assert.ok(pinsAfterRevoke.pins.some(p => p.kind === 'FIELD_SEMANTIC_SET' && !p.ok),
      'TC62-VERSION-028: 失败的钉必须指名道姓');
    ok('TC62-VERSION-028 REVOKED 传播且毁掉复现（无边级豁免）');

    // 按返回的 id 精确取，不按 created_at 排序取"最后一条"——同一秒内两次传播的
    // ISO 时间戳可能相同，靠排序取会拿到另一条，测试就会随机绿随机红。
    const audit = db.prepare('SELECT * FROM artifact_invalidations WHERE invalidation_id=?').get(revokeRun.invalidation_id);
    assert.strictEqual(audit.target_status, 'REVOKED', 'TC62-VERSION-029: 审计记录目标状态');
    assert.strictEqual(audit.trigger, 'MAPPING_REVOKED', 'TC62-VERSION-029: 审计记录触发原因');
    assert.strictEqual(hash.contentSha256(JSON.parse(audit.impact_json)), audit.impact_sha256,
      'TC62-VERSION-029: 影响面哈希可复算');
    ok('TC62-VERSION-029 失效审计可复算');

    // SUPERSEDED 不传播：新图谱版本顶替旧版本，旧清单仍 ACTIVE
    const PC2 = 'G3SUP';
    const gOld = svc.register({ kind: 'GRAPH_REVISION', scopeKey: PC2, content: { rev: 1 }, createdBy: 'tester' }, db);
    const mOld = svc.register({
      kind: 'COMPILER_MANIFEST', scopeKey: PC2, content: { run: 1 }, createdBy: 'tester', upstream: [gOld],
    }, db);
    const gNew = svc.register({ kind: 'GRAPH_REVISION', scopeKey: PC2, content: { rev: 2 }, createdBy: 'tester' }, db);
    const superseded = svc.supersedeOlder('GRAPH_REVISION', PC2, gNew, db);
    assert.strictEqual(superseded, 1, 'TC62-VERSION-030: 旧版本被顶替');
    assert.strictEqual(svc.get(gOld, db).status, 'SUPERSEDED', 'TC62-VERSION-030: 旧图谱版本 SUPERSEDED');
    assert.strictEqual(svc.get(mOld, db).status, 'ACTIVE',
      'TC62-VERSION-030: 引用被顶替版本的历史清单不得被标脏——它引用的正是它应该引用的');
    assert.strictEqual(svc.resolveCurrent('GRAPH_REVISION', PC2, db).artifact_uid, gNew,
      'TC62-VERSION-030: 当前版本解析到新的');
    ok('TC62-VERSION-030 SUPERSEDED 不传播（版本更替 ≠ 失效）');

    throwsCode(() => svc.register({
      kind: 'COMPILER_MANIFEST', scopeKey: PC, content: { run: 2 }, createdBy: 't', upstream: [sUid],
    }, db), contract.ARTIFACT_VERSION_CODES.UPSTREAM_NOT_ACTIVE, 'TC62-VERSION-031');
    ok('TC62-VERSION-031 已失效的上游不得作为新工件的依据');

    // ══ 组 5：锚计算与既有清单接入 ═════════════════════════════════════════
    console.log('\n── TC62-VERSION 锚计算与清单接入 ──');

    const ANCHOR_PC = 'G3ANCHOR';
    graph.upsertField({ field_code: 'g3_temp', field_name: 'G3 温度', unit: '°C' });
    db.prepare("UPDATE field_dictionary SET process_code=? WHERE field_code='g3_temp'").run(ANCHOR_PC);
    const nodeId = graph.addNode({ displayName: 'G3 反应器', nodeCode: 'G3-R101', processCode: ANCHOR_PC }).node_id;

    const anchor1 = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db);
    const anchor2 = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db);
    assert.deepStrictEqual(anchor1, anchor2, 'TC62-VERSION-032: 库未变时锚必须完全一致');
    ok('TC62-VERSION-032 同一库状态两次计算得同一组锚');

    // 改图谱 → 图谱锚变，单位锚不变（作用域隔离的直接证据）
    graph.addNode({ displayName: 'G3 换热器', nodeCode: 'G3-E101', processCode: ANCHOR_PC });
    const anchor3 = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db);
    assert.notStrictEqual(anchor3.graph, anchor1.graph, 'TC62-VERSION-033: 新增节点必须改变图谱锚');
    assert.strictEqual(anchor3.units, anchor1.units, 'TC62-VERSION-033: 改图谱不得改变单位锚');
    assert.strictEqual(svc.get(anchor1.graph, db).status, 'SUPERSEDED', 'TC62-VERSION-033: 旧图谱锚被顶替');
    ok('TC62-VERSION-033 图谱锚随内容变、单位锚不受牵连');

    // 画布坐标变动刻意不进哈希：挪一个节点不应让全部历史决策过期
    db.prepare('UPDATE cp_graph_nodes SET x=x+137, y=y+42 WHERE node_id=?').run(nodeId);
    assert.strictEqual(svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).graph, anchor3.graph,
      'TC62-VERSION-034: 画布坐标不进图谱版本');
    ok('TC62-VERSION-034 画布坐标不进版本（刻意取舍，改动须升契约）');

    // 语义修订 → 语义锚变
    const semSvc = require(path.join(ROOT, 'dist/services/industrial-semantic-service')).industrialSemanticService;
    const semBefore = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).semantics;
    semSvc.revise('g3_temp', { quantity_kind: 'TEMPERATURE', canonical_unit: '°C', process_code: ANCHOR_PC },
      'engineer-1', 'G3 锚联动验证');
    assert.notStrictEqual(svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).semantics, semBefore,
      'TC62-VERSION-035: 语义修订必须改变语义锚（G2 的 semantic_sha256 在此被真正消费）');
    ok('TC62-VERSION-035 语义修订联动语义锚');

    // 约束规则启停 → 约束锚变
    const conBefore = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).constraints;
    db.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
    const conAfter = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).constraints;
    assert.notStrictEqual(conAfter, conBefore, 'TC62-VERSION-036: 禁用规则等于放宽准入，必须换版本');
    db.prepare("UPDATE constraint_rules SET enabled=1 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
    assert.strictEqual(svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db).constraints, conBefore,
      'TC62-VERSION-036: 恢复后回到原版本（内容寻址的直接体现）');
    ok('TC62-VERSION-036 约束启停联动约束锚且可回归');

    // 既有清单：三个锚列此前恒为 NULL
    const { runManifestService } = require(path.join(ROOT, 'dist/services/run-manifest-service'));
    const manifestId = runManifestService.createOn(db, {
      entityType: 'scaleup_run', entityId: 4242, inputSnapshot: { probe: true },
      processCode: ANCHOR_PC, algorithmVersion: 'g3-test',
    });
    const manifestRow = db.prepare('SELECT * FROM decision_run_manifests WHERE id=?').get(manifestId);
    assert.ok(manifestRow.graph_sha256, 'TC62-VERSION-037: graph_sha256 不得再为 NULL');
    assert.ok(manifestRow.rule_set_sha256, 'TC62-VERSION-037: rule_set_sha256 不得再为 NULL');
    assert.ok(manifestRow.unit_set_sha256, 'TC62-VERSION-037: unit_set_sha256 不得再为 NULL');
    assert.ok(manifestRow.compiler_artifact_uid, 'TC62-VERSION-037: 清单必须接入工件登记');
    const current = svc.ensureCurrentAnchors(ANCHOR_PC, 'tester', db);
    assert.strictEqual(manifestRow.graph_sha256, contract.parseArtifactUid(current.graph).sha256,
      'TC62-VERSION-037: 清单锚必须等于当时的图谱版本哈希');
    ok('TC62-VERSION-037 清单三个版本锚不再恒 NULL 并接入 DAG');

    // 改图谱后，失效可以真正传播到那条清单——这是本门存在的理由
    graph.addNode({ displayName: 'G3 泵', nodeCode: 'G3-P101', processCode: ANCHOR_PC });
    const impacted = svc.previewInvalidation(current.graph, db);
    assert.ok(impacted.affected_uids.includes(manifestRow.compiler_artifact_uid),
      'TC62-VERSION-038: 图谱变动必须能定位到依赖它的历史清单');
    svc.propagate({ rootUid: current.graph, targetStatus: 'STALE', reason: '图谱新增泵节点', actor: 'tester', trigger: 'GRAPH_CHANGED' }, db);
    assert.strictEqual(svc.get(manifestRow.compiler_artifact_uid, db).status, 'STALE',
      'TC62-VERSION-038: 历史清单转 STALE');
    ok('TC62-VERSION-038 图谱变动 → 历史清单定向失效（G3 的目的达成）');

    // ══ 组 6：迁移 ═════════════════════════════════════════════════════════
    console.log('\n── TC62-VERSION 迁移 v71 ──');

    const currentHead = db.pragma('user_version', { simple: true });
    assert.strictEqual(currentHead, migrations.LATEST_MIGRATION_VERSION,
      'TC62-VERSION-039: 测试库必须迁移到仓库当前 head');
    assert.ok(currentHead >= 71,
      'TC62-VERSION-039: 当前 head 必须包含 v71 版本与哈希契约包');
    for (const table of ['artifact_versions', 'artifact_dependency_edges', 'artifact_invalidations']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),
        `TC62-VERSION-039: 缺表 ${table}`);
    }
    ok('TC62-VERSION-039 v71 产物就位');

    // 最小结构库自足性（v70 踩过"兼容映射炸掉必需迁移"的坑，此处同型防复发）
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const miniPath = path.join(dir, 'minimal71.db');
    const mini = new Database(miniPath);
    try {
      let miniError = null;
      try { migrations.migrateV71ForTest(mini); } catch (error) { miniError = error; }
      assert.strictEqual(miniError, null,
        `TC62-VERSION-040: v71 必须能在完全空库上执行（不得依赖任何既有表），实际报错：${miniError && miniError.message}`);
      assert.ok(mini.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='artifact_versions'").get(),
        'TC62-VERSION-040: 空库上仍建表');
      ok('TC62-VERSION-040 v71 在空库上自足（不引用任何后期追加列）');
    } finally {
      try { mini.close(); } catch (_) { /* 关库失败不掩盖主错误 */ }
    }

    console.log(`\n[V6.2 G3] 版本与哈希契约通过（门 TC62-VERSION，${passed} 项）`);
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) { /* 关库失败不掩盖主错误 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* 临时目录回收失败不阻断 */ }
  }
  // 不用 app.quit()：实测其会吞掉退出码（见 scripts/test-exit-code-census.js）。
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
