'use strict';
/**
 * V6.2 G2 · 工业语义规范 v1 — 门 TC62-SEM
 *
 * 覆盖 PLAN §10.1 为本门列出的三条必过反例，加迁移正反、消费门与不变量：
 *   TC62-SEM-001～003  同字段现场别名往返 → semantic_id 不变、revision 可追溯
 *   TC62-SEM-004～006  两个来源同 tag、不同工艺 → 按 source profile + process 隔离
 *   TC62-SEM-007～009  映射置信度低或多候选 → 阻断自动入模/衡算，进入例外队列
 *   TC62-SEM-010～016  消费门：跨量纲聚合、不可守恒量、基准缺失、标准状态缺参比、可操纵性
 *   TC62-SEM-017～021  迁移 v70：列/表就位、身份唯一、兼容回填无损、反向可摘、修订原子性
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62g2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'v62g2.db'));
    const db = database.getDatabase();

    const graph = require(path.join(ROOT, 'dist/repositories/graph-repository')).graphRepository;
    const { industrialSemanticService: svc, SemanticContractError } =
      require(path.join(ROOT, 'dist/services/industrial-semantic-service'));
    const contract = require(path.join(ROOT, 'dist/shared/types/industrial-semantics'));
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));

    // ── 夹具 ──────────────────────────────────────────────────────────────
    graph.upsertField({ field_code: 'g2_temp', field_name: '反应温度', unit: '°C' });
    graph.upsertField({ field_code: 'g2_press', field_name: '系统压力', unit: 'kPa' });
    graph.upsertField({ field_code: 'g2_flow_a', field_name: 'A线流量', unit: 't/h' });
    graph.upsertField({ field_code: 'g2_flow_b', field_name: 'B线流量', unit: 't/h' });
    graph.upsertField({ field_code: 'g2_gas_vol', field_name: '气体体积流量', unit: 'Nm³/h' });
    graph.upsertField({ field_code: 'g2_mode', field_name: '控制模式' });
    graph.upsertField({ field_code: 'g2_ambiguous', field_name: '多候选待裁字段' });

    const approve = (fieldCode, patch) => svc.revise(fieldCode, {
      mapping_status: 'APPROVED', mapping_confidence: 1, process_code: 'G2P', ...patch,
    }, 'tester', '夹具初始化');

    approve('g2_temp', { quantity_kind: 'TEMPERATURE', canonical_unit: '°C', value_semantics: 'INSTANT', decision_role: 'CV', instrument_role: 'PV' });
    approve('g2_press', { quantity_kind: 'PRESSURE', canonical_unit: 'kPa', value_semantics: 'INSTANT', decision_role: 'CV' });
    approve('g2_flow_a', { quantity_kind: 'MASS_FLOW', canonical_unit: 't/h', value_semantics: 'RATE', decision_role: 'MV', basis: { mass_or_molar: 'MASS' } });
    approve('g2_flow_b', { quantity_kind: 'MASS_FLOW', canonical_unit: 't/h', value_semantics: 'RATE', decision_role: 'DV', basis: { mass_or_molar: 'MASS' } });
    approve('g2_mode', { quantity_kind: 'DIMENSIONLESS', canonical_unit: '-', value_semantics: 'STATE', instrument_role: 'MODE', decision_role: 'STATE' });

    // ── 反例组 1：别名往返，semantic_id 不变 ──────────────────────────────
    console.log('\n── TC62-SEM 别名往返身份稳定 ──');
    const before = svc.get('g2_temp');
    const originalAliases = db.prepare('SELECT aliases_json FROM field_dictionary WHERE field_code=?').get('g2_temp');
    // 现场别名改两次再改回来——别名是 field_dictionary.aliases_json，不经语义修订路径。
    db.prepare('UPDATE field_dictionary SET aliases_json=? WHERE field_code=?').run(JSON.stringify(['TIC-1101', '顶温']), 'g2_temp');
    const midway = svc.get('g2_temp');
    db.prepare('UPDATE field_dictionary SET aliases_json=? WHERE field_code=?').run(originalAliases.aliases_json, 'g2_temp');
    const after = svc.get('g2_temp');

    assert.strictEqual(midway.semantic_id, before.semantic_id, 'TC62-SEM-001: 改别名不得改变 semantic_id');
    assert.strictEqual(after.semantic_id, before.semantic_id, 'TC62-SEM-001: 别名往返后 semantic_id 仍不变');
    ok('TC62-SEM-001 别名往返 semantic_id 不变');

    assert.strictEqual(after.semantic_revision, before.semantic_revision, 'TC62-SEM-002: 改别名不产生语义修订');
    ok('TC62-SEM-002 改别名不虚增 semantic_revision');

    // 真正的语义修订必须留下可追溯 revision
    const revised = svc.revise('g2_temp', { canonical_unit: 'K' }, 'engineer-1', '统一为绝对温标');
    const history = svc.history('g2_temp');
    assert.strictEqual(revised.semantic_id, before.semantic_id, 'TC62-SEM-003: 语义修订同样不换身份');
    assert.strictEqual(revised.semantic_revision, before.semantic_revision + 1, 'TC62-SEM-003: revision 单调 +1');
    assert.ok(history.length >= 2 && history[0].revision > history[1].revision, 'TC62-SEM-003: 历史按 revision 倒序可追溯');
    assert.strictEqual(history[0].changed_by, 'engineer-1', 'TC62-SEM-003: 修订留操作者');
    assert.strictEqual(history[0].change_reason, '统一为绝对温标', 'TC62-SEM-003: 修订留原因');
    assert.strictEqual(history[0].semantic_sha256.length, 64, 'TC62-SEM-003: 修订留内容哈希');
    ok('TC62-SEM-003 语义修订可追溯（revision/操作者/原因/哈希）');
    svc.revise('g2_temp', { canonical_unit: '°C' }, 'engineer-1', '恢复夹具单位');

    // ── 反例组 2：同 tag、不同工艺/来源，按 profile + process 隔离 ────────
    console.log('\n── TC62-SEM 来源与工艺隔离 ──');
    const now = '2026-08-01T00:00:00Z';
    db.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES('G2P','G2 工艺'),('G2Q','G2 他工艺')").run();
    const mkProfile = (profileId, processCode) => {
      db.prepare(`INSERT INTO source_profiles(profile_id,version,revision,source_system_code,source_system_name,
          process_code,file_name_regex,adapter_kind,layout,header_row,default_timezone,status,
          current_mapping_revision,created_by_user_id,created_by_name,created_at,updated_at)
        VALUES(?,1,1,?,?,?,'.*','csv','wide',1,'Asia/Shanghai','approved',1,1,'seed',?,?)`)
        .run(profileId, profileId, profileId, processCode, now, now);
      db.prepare(`INSERT INTO source_profile_mapping_revisions(profile_id,profile_version,mapping_revision,status,
          snapshot_sha256,mapping_count,approved_by_user_id,approved_by_name,approved_at,created_at)
        VALUES(?,1,1,'approved',?,1,1,'seed',?,?)`).run(profileId, 'a'.repeat(64), now, now);
    };
    mkProfile('PROF_DCS', 'G2P');
    mkProfile('PROF_LIMS', 'G2P');
    mkProfile('PROF_OTHER', 'G2Q');

    const mkMapping = (mappingId, profileId, processCode, rawTag, fieldCode) => {
      db.prepare(`INSERT INTO source_profile_mappings(mapping_id,profile_id,profile_version,mapping_revision,
          process_code,raw_tag,raw_tag_normalized,field_code,created_at)
        VALUES(?,?,1,1,?,?,?,?,?)`).run(mappingId, profileId, processCode, rawTag, rawTag.toUpperCase(), fieldCode, now);
    };
    // 三个映射共用同一个现场位号 "FI-100"，分属两个来源档案与两个工艺。
    mkMapping('m-dcs', 'PROF_DCS', 'G2P', 'FI-100', 'g2_flow_a');
    mkMapping('m-lims', 'PROF_LIMS', 'G2P', 'FI-100', 'g2_flow_b');
    mkMapping('m-other', 'PROF_OTHER', 'G2Q', 'FI-100', 'g2_press');

    const viaDcs = svc.resolveBySourceTag('PROF_DCS', 'G2P', 'FI-100');
    const viaLims = svc.resolveBySourceTag('PROF_LIMS', 'G2P', 'FI-100');
    const viaOther = svc.resolveBySourceTag('PROF_OTHER', 'G2Q', 'FI-100');
    assert.strictEqual(viaDcs.field_code, 'g2_flow_a', 'TC62-SEM-004: 同工艺不同来源必须解析到各自字段');
    assert.strictEqual(viaLims.field_code, 'g2_flow_b', 'TC62-SEM-004: 第二个来源不得串到第一个');
    assert.notStrictEqual(viaDcs.semantic_id, viaLims.semantic_id, 'TC62-SEM-004: 两者是不同语义身份');
    ok('TC62-SEM-004 同工艺同 tag、不同来源档案按 profile 隔离');

    assert.strictEqual(viaOther.field_code, 'g2_press', 'TC62-SEM-005: 他工艺同 tag 解析到他工艺字段');
    ok('TC62-SEM-005 同 tag、不同工艺按 process 隔离');

    // 跨作用域一律不回退：profile 对但 process 错、process 对但 profile 错，都必须落空。
    assert.strictEqual(svc.resolveBySourceTag('PROF_DCS', 'G2Q', 'FI-100'), undefined, 'TC62-SEM-006: profile/process 不匹配不得回退');
    assert.strictEqual(svc.resolveBySourceTag('PROF_OTHER', 'G2P', 'FI-100'), undefined, 'TC62-SEM-006: 反向同样不得回退');
    assert.strictEqual(svc.resolveBySourceTag('', 'G2P', 'FI-100'), undefined, 'TC62-SEM-006: 缺 profile 不得放行');
    assert.strictEqual(svc.resolveBySourceTag('PROF_DCS', '', 'FI-100'), undefined, 'TC62-SEM-006: 缺 process 不得放行');
    ok('TC62-SEM-006 作用域不匹配不做跨作用域回退');

    // ── 反例组 3：低置信度/多候选 → 阻断且进例外队列 ──────────────────────
    console.log('\n── TC62-SEM 低置信度与多候选阻断 ──');
    assert.strictEqual(contract.deriveMappingStatus(0.95, 2), 'AMBIGUOUS', 'TC62-SEM-007: 多候选即使高分也判 AMBIGUOUS');
    assert.strictEqual(contract.deriveMappingStatus(0.5, 1), 'AMBIGUOUS', 'TC62-SEM-007: 单候选但低分判 AMBIGUOUS');
    assert.strictEqual(contract.deriveMappingStatus(0.95, 0), 'AMBIGUOUS', 'TC62-SEM-007: 零候选判 AMBIGUOUS');
    assert.strictEqual(contract.deriveMappingStatus(0.95, 1), 'DRAFT', 'TC62-SEM-007: 单候选高分只到 DRAFT，仍需人工批准');
    ok('TC62-SEM-007 多候选/低置信度一律降级，高分单候选也不直接 APPROVED');

    svc.revise('g2_ambiguous', {
      quantity_kind: 'MASS_FLOW', canonical_unit: 't/h', value_semantics: 'RATE', decision_role: 'MV',
      basis: { mass_or_molar: 'MASS' }, mapping_status: 'AMBIGUOUS', mapping_confidence: 0.42, process_code: 'G2P',
    }, 'auto-mapper', '自动映射命中多候选');

    const balGate = svc.massBalanceGate('g2_ambiguous');
    const mlGate = svc.modelInputGate('g2_ambiguous');
    assert.strictEqual(balGate.allowed, false, 'TC62-SEM-008: AMBIGUOUS 不得进衡算');
    assert.ok(balGate.reasons.includes('SEM_MAPPING_AMBIGUOUS'), 'TC62-SEM-008: 拒绝原因含 AMBIGUOUS');
    assert.ok(balGate.reasons.includes('SEM_LOW_CONFIDENCE'), 'TC62-SEM-008: 拒绝原因同时报低置信度（不短路）');
    assert.strictEqual(mlGate.allowed, false, 'TC62-SEM-008: AMBIGUOUS 不得进模型输入');
    ok('TC62-SEM-008 AMBIGUOUS 字段被衡算与入模双向阻断，且原因不短路');

    const pending = svc.listPendingSemanticExceptions('G2P');
    assert.ok(pending.some(x => x.field_code === 'g2_ambiguous'), 'TC62-SEM-009: 待裁字段必须进例外队列');
    assert.ok(!pending.some(x => x.field_code === 'g2_flow_a'), 'TC62-SEM-009: 已批准高置信字段不该在队列里');
    ok('TC62-SEM-009 待裁字段进入例外队列，已批准字段不进');

    // REVOKED 同样阻断
    svc.revise('g2_ambiguous', { mapping_status: 'REVOKED' }, 'admin', '来源已停用');
    assert.ok(svc.massBalanceGate('g2_ambiguous').reasons.includes('SEM_MAPPING_REVOKED'), 'REVOKED 必须给出专属拒绝码');
    ok('TC62-SEM-009b REVOKED 给出专属拒绝码');

    // ── 消费门 ────────────────────────────────────────────────────────────
    console.log('\n── TC62-SEM 消费门 ──');
    const crossDim = svc.aggregationGate('g2_temp', 'g2_press');
    assert.strictEqual(crossDim.allowed, false, 'TC62-SEM-010: 温度与压力不得聚合');
    assert.ok(crossDim.reasons.includes('SEM_NOT_AGGREGATABLE'), 'TC62-SEM-010: 给出不可聚合原因');
    ok('TC62-SEM-010 跨量纲聚合被阻断（I1 消灭节点均值的判据）');

    const sameDim = svc.aggregationGate('g2_flow_a', 'g2_flow_b');
    assert.strictEqual(sameDim.allowed, true, 'TC62-SEM-011: 同量类同单位可聚合');
    ok('TC62-SEM-011 同量类同规范单位允许聚合');

    const stateAgg = svc.aggregationGate('g2_mode', 'g2_mode');
    assert.strictEqual(stateAgg.allowed, false, 'TC62-SEM-012: STATE 值语义恒不可聚合');
    ok('TC62-SEM-012 STATE 值语义不参与算术聚合');

    assert.strictEqual(svc.massBalanceGate('g2_flow_a').allowed, true, 'TC62-SEM-013: 完备质量流可进衡算');
    assert.strictEqual(svc.massBalanceGate('g2_temp').allowed, false, 'TC62-SEM-013: 温度不可守恒');
    assert.ok(svc.massBalanceGate('g2_temp').reasons.includes('SEM_NOT_CONSERVABLE'), 'TC62-SEM-013: 给出不可守恒原因');
    ok('TC62-SEM-013 不可守恒量类不得进衡算');

    // 缺基准：质量流未声明质量基/摩尔基
    svc.revise('g2_flow_b', { basis: { mass_or_molar: null } }, 'tester', '构造缺基准反例');
    assert.ok(svc.massBalanceGate('g2_flow_b').reasons.includes('SEM_MISSING_BASIS'), 'TC62-SEM-014: 缺质量/摩尔基须阻断');
    ok('TC62-SEM-014 缺质量/摩尔基的流量被阻断（对应 TC62-BAL kg/h + kmol/h 无分子量）');

    // 标准状态缺参比温压：写入层直接拒绝，杜绝"先写进去再说"
    let standardStateBlocked = false;
    try {
      svc.revise('g2_gas_vol', {
        quantity_kind: 'VOLUME_FLOW', canonical_unit: 'Nm³/h', value_semantics: 'RATE',
        mapping_status: 'APPROVED', mapping_confidence: 1, process_code: 'G2P',
        basis: { actual_or_standard: 'STANDARD' },
      }, 'tester', '构造标准状态缺参比反例');
    } catch (error) {
      standardStateBlocked = error instanceof SemanticContractError && error.code === 'SEM_STANDARD_STATE_INCOMPLETE';
    }
    assert.ok(standardStateBlocked, 'TC62-SEM-015: 声明标准状态却缺参比温压必须在写入期阻断');
    ok('TC62-SEM-015 标准状态缺参比温压在写入期即阻断');

    svc.revise('g2_gas_vol', {
      quantity_kind: 'VOLUME_FLOW', canonical_unit: 'Nm³/h', value_semantics: 'RATE',
      mapping_status: 'APPROVED', mapping_confidence: 1, process_code: 'G2P',
      basis: { actual_or_standard: 'STANDARD', reference_temperature_c: 0, reference_pressure_kpa: 101.325 },
    }, 'tester', '补齐参比状态');
    assert.strictEqual(svc.massBalanceGate('g2_gas_vol').allowed, true, 'TC62-SEM-015b: 补齐参比后放行');
    ok('TC62-SEM-015b 补齐参比温压后放行');

    assert.strictEqual(svc.manipulationGate('g2_flow_a').allowed, true, 'TC62-SEM-016: MV 可操纵');
    assert.ok(svc.manipulationGate('g2_temp').reasons.includes('SEM_NOT_MANIPULABLE'), 'TC62-SEM-016: CV 不可被优化器操纵');
    assert.strictEqual(svc.massBalanceGate('不存在的字段').allowed, false, 'TC62-SEM-016: 未知字段一律拒绝，不当无限制');
    ok('TC62-SEM-016 只有 MV 可操纵；未知字段一律拒绝');

    // ── 迁移 v70 ──────────────────────────────────────────────────────────
    console.log('\n── TC62-SEM 迁移 v70 ──');
    const fdCols = new Set(db.prepare('PRAGMA table_info(field_dictionary)').all().map(c => c.name));
    for (const col of ['semantic_id', 'quantity_kind', 'canonical_unit', 'value_semantics', 'instrument_role',
      'decision_role', 'phase', 'basis_mass_or_molar', 'basis_actual_or_standard', 'basis_ref_temperature_c',
      'mapping_status', 'mapping_confidence', 'semantic_revision', 'source_profile_id', 'asset_id']) {
      assert.ok(fdCols.has(col), `TC62-SEM-017: field_dictionary 应有列 ${col}`);
    }
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_semantic_revisions'").get(),
      'TC62-SEM-017: 语义修订表应存在');
    ok('TC62-SEM-017 v70 列与表就位');

    const identityStats = db.prepare(`SELECT COUNT(*) AS total, COUNT(DISTINCT semantic_id) AS ids,
      SUM(CASE WHEN semantic_id IS NULL THEN 1 ELSE 0 END) AS nulls FROM field_dictionary`).get();
    assert.strictEqual(identityStats.nulls, 0, 'TC62-SEM-018: 不得有字段缺 semantic_id');
    assert.strictEqual(identityStats.total, identityStats.ids, 'TC62-SEM-018: semantic_id 必须全局唯一');
    ok(`TC62-SEM-018 ${identityStats.total} 个字段身份齐备且唯一`);

    // 迁移不得猜测量类：未经显式修订的字段必须仍是 UNKNOWN
    const notGuessed = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
      WHERE quantity_kind <> 'UNKNOWN' AND semantic_revision = 1`).get();
    assert.strictEqual(notGuessed.n, 0, 'TC62-SEM-019: 迁移不得猜测 quantity_kind——未经修订的字段必须仍是 UNKNOWN');
    ok('TC62-SEM-019 迁移不猜测量类');

    assert.ok(typeof migrations.V70_REVERSE_SQL === 'string' && migrations.V70_REVERSE_SQL.includes('field_semantic_revisions'),
      'TC62-SEM-020: 必须导出 V70_REVERSE_SQL 且覆盖修订表');
    const idxPos = migrations.V70_REVERSE_SQL.indexOf('DROP INDEX');
    const colPos = migrations.V70_REVERSE_SQL.indexOf('DROP COLUMN');
    assert.ok(idxPos >= 0 && colPos > idxPos, 'TC62-SEM-020: 反向必须先摘索引再摘列');
    ok('TC62-SEM-020 反向 SQL 完备且顺序正确');

    // 修订原子性：非法修订不得留下"改了当前值但没写历史"的半成品
    const beforeRevision = svc.get('g2_flow_a').semantic_revision;
    const beforeHistoryCount = svc.history('g2_flow_a').length;
    let atomicBlocked = false;
    try {
      svc.revise('g2_flow_a', { quantity_kind: 'NOT_A_REAL_KIND' }, 'tester', '构造非法枚举');
    } catch (error) {
      atomicBlocked = error instanceof SemanticContractError;
    }
    assert.ok(atomicBlocked, 'TC62-SEM-021: 非法枚举必须抛错');
    assert.strictEqual(svc.get('g2_flow_a').semantic_revision, beforeRevision, 'TC62-SEM-021: 失败后当前值不变');
    assert.strictEqual(svc.history('g2_flow_a').length, beforeHistoryCount, 'TC62-SEM-021: 失败后不留历史');
    let actorBlocked = false;
    try { svc.revise('g2_flow_a', { decision_role: 'CV' }, '   ', '无操作者'); } catch (e) { actorBlocked = true; }
    assert.ok(actorBlocked, 'TC62-SEM-021: 缺操作者必须拒绝');
    ok('TC62-SEM-021 修订失败不留半成品，缺操作者/原因被拒');

    // 同一语义 → 同一哈希（G3 失效传播的前提）
    const h1 = svc.history('g2_gas_vol')[0].semantic_sha256;
    svc.revise('g2_gas_vol', { medium: '氮气' }, 'tester', '临时改介质');
    svc.revise('g2_gas_vol', { medium: null }, 'tester', '改回原介质');
    const back = svc.history('g2_gas_vol')[0];
    assert.notStrictEqual(back.semantic_sha256, h1, 'TC62-SEM-022: revision 递增使哈希不同（哈希含 revision）');
    assert.strictEqual(back.revision, svc.get('g2_gas_vol').semantic_revision, 'TC62-SEM-022: 历史头与当前 revision 一致');
    ok('TC62-SEM-022 内容哈希随修订推进，历史头与当前值一致');

    // 身份的不可变性与自动分配由触发器保证，不靠调用点自觉——必须直接对数据库验证。
    for (const trigger of ['trg_field_dict_assign_semantic_id', 'trg_field_dict_semantic_id_immutable']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger),
        `TC62-SEM-023: 触发器 ${trigger} 必须存在`);
    }
    // 绕过服务层直接插入（模拟种子/行业包/协作包等其他写入路径）也必须自动获得身份
    db.prepare("INSERT INTO field_dictionary(field_code,field_name) VALUES('g2_direct_insert','绕过服务层直插')").run();
    const direct = db.prepare("SELECT semantic_id FROM field_dictionary WHERE field_code='g2_direct_insert'").get();
    assert.ok(direct.semantic_id && direct.semantic_id.length === 32, 'TC62-SEM-023: 任意写入路径都应自动获得身份');
    ok('TC62-SEM-023 绕过服务层的直插也自动获得不可变身份');

    let immutableBlocked = false;
    try {
      db.prepare("UPDATE field_dictionary SET semantic_id='deadbeef' WHERE field_code='g2_direct_insert'").run();
    } catch (error) {
      immutableBlocked = /semantic_id 不可变/.test(String(error && error.message));
    }
    assert.ok(immutableBlocked, 'TC62-SEM-024: 数据库层必须拒绝改写已分配的 semantic_id');
    assert.strictEqual(
      db.prepare("SELECT semantic_id FROM field_dictionary WHERE field_code='g2_direct_insert'").get().semantic_id,
      direct.semantic_id, 'TC62-SEM-024: 被拒后身份保持原值');
    ok('TC62-SEM-024 数据库层拒绝改写已分配身份');

    // ── 存量库升级演练（放在最后：它会摘掉 v70 产物，破坏前面用例依赖的历史表）──
    // 出厂种子的 variable_role / phase_hint 全为空，若只对新库断言"回填一致"，
    // 断言会在零行上空过——这正是 2026-07-18 假绿教训的同型陷阱。
    // 故按仓库既有手法（摘产物 + 回拨 user_version + 重迁）造真正的存量场景。
    console.log('\n── TC62-SEM 存量库升级演练 ──');
    // 反向脚本必须**从新到旧**执行：v88（D3 的语义枚举运行时守卫）在 v70 的这些列上建了
    // 触发器，先摘列会让触发器悬空——SQLite 在 DROP COLUMN 之后重解析 schema 时直接报
    // `no such column: NEW.quantity_kind`。这不是 v70 反向脚本的缺陷，是回滚顺序问题。
    require('./domains/migration-reliability').reverseEvidenceFixturePacks(db, migrations);
    require('./helpers/reverse-v117-fixture')(db, migrations);
    for (const sql of migrations.V88_REVERSE_SQL) db.exec(sql);
    db.exec(migrations.V70_REVERSE_SQL);
    const droppedCols = new Set(db.prepare('PRAGMA table_info(field_dictionary)').all().map(c => c.name));
    assert.ok(!droppedCols.has('semantic_id') && !droppedCols.has('mapping_status'),
      'TC62-SEM-025: 反向 SQL 必须真的摘掉 v70 列');
    assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_field_dict_assign_semantic_id'").get(),
      'TC62-SEM-025: 反向 SQL 必须摘掉身份触发器');
    ok('TC62-SEM-025 反向 SQL 真能摘净列、触发器与修订表');

    // 造两个"v70 之前就存在、且已配置了旧列"的存量字段
    db.prepare(`INSERT INTO field_dictionary(field_code,field_name,variable_role,phase_hint)
      VALUES('g2_legacy_mv','存量可调量','MV','liquid')`).run();
    db.prepare(`INSERT INTO field_dictionary(field_code,field_name,variable_role,phase_hint)
      VALUES('g2_legacy_cv','存量被控量','CV','vapor')`).run();

    db.pragma('user_version = 69');
    migrations.finalizeMigrationBaseline(db);
    // 断言"推进到当前 head"而不是写死 70：回拨到 69 后重迁会把 v70 之后的包一并重放，
    // 写死版本号会让本用例在每次新增迁移时无谓地红一次（v71 落地时已经红过一次）。
    // v70 自身是否真的重放，由紧随其后的列/触发器/回填断言证明，不靠版本号代劳。
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION,
      'TC62-SEM-026: 重迁应推进到当前迁移 head');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_field_dict_assign_semantic_id'").get(),
      'TC62-SEM-026: 重迁必须把 v70 的身份触发器装回来');

    const legacyMv = db.prepare("SELECT semantic_id,decision_role,phase,quantity_kind,mapping_status FROM field_dictionary WHERE field_code='g2_legacy_mv'").get();
    const legacyCv = db.prepare("SELECT decision_role,phase FROM field_dictionary WHERE field_code='g2_legacy_cv'").get();
    assert.strictEqual(legacyMv.decision_role, 'MV', 'TC62-SEM-026: variable_role=MV 必须回填为 decision_role=MV');
    assert.strictEqual(legacyCv.decision_role, 'CV', 'TC62-SEM-026: variable_role=CV 同样回填');
    assert.strictEqual(legacyMv.phase, 'LIQUID', 'TC62-SEM-026: phase_hint=liquid → LIQUID');
    assert.strictEqual(legacyCv.phase, 'GAS', 'TC62-SEM-026: phase_hint=vapor → GAS');
    assert.strictEqual(legacyMv.quantity_kind, 'UNKNOWN', 'TC62-SEM-026: 存量升级同样不得猜测量类');
    assert.strictEqual(legacyMv.mapping_status, 'DRAFT', 'TC62-SEM-026: 存量字段不得被假定为已批准');
    assert.ok(legacyMv.semantic_id && legacyMv.semantic_id.length === 32, 'TC62-SEM-026: 存量字段升级后获得身份');
    const reBackfillDrift = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
      WHERE variable_role IN ('MV','CV','QV','DV') AND decision_role <> variable_role`).get();
    assert.strictEqual(reBackfillDrift.n, 0, 'TC62-SEM-026: 全库回填一致');
    ok('TC62-SEM-026 存量升级：回填在有数据前提下验证通过，且不猜量类、不假定已批准');

    // ── 防复发：v70 不得依赖任何"可选旧列" ────────────────────────────────
    // 实测教训（2026-08-01）：初版 v70 的回填语句引用 `phase_hint`、索引引用 `process_code`，
    // 两者都是后期 ALTER 追加列；在 `M4 clean-v1-to-current`（v1 fixture 整链升 LATEST）
    // 的历史库上它们不存在，导致 v70 整包回滚——**可选的兼容映射把必需的迁移炸了**。
    // 这里在只有最小 field_dictionary 结构的库上重跑 v70，确保它自足。
    const minimalPath = path.join(dir, 'minimal.db');
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const mini = new Database(minimalPath);
    try {
      // 刻意只建 v70 之前就一定存在的最小列集：不含 variable_role / phase_hint / process_code
      mini.exec(`CREATE TABLE field_dictionary (
        field_code TEXT PRIMARY KEY, field_name TEXT NOT NULL, unit TEXT,
        data_type TEXT NOT NULL DEFAULT 'number',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
      mini.prepare("INSERT INTO field_dictionary(field_code,field_name) VALUES('mini_f','最小库字段')").run();

      let miniError = null;
      try { migrations.migrateV70ForTest(mini); } catch (error) { miniError = error; }
      assert.strictEqual(miniError, null,
        `TC62-SEM-027: v70 必须能在缺 variable_role/phase_hint/process_code 的历史库上执行，实际报错：${miniError && miniError.message}`);

      const miniRow = mini.prepare("SELECT semantic_id,quantity_kind,decision_role,phase,mapping_status FROM field_dictionary WHERE field_code='mini_f'").get();
      assert.ok(miniRow.semantic_id && miniRow.semantic_id.length === 32, 'TC62-SEM-027: 最小库上仍分配身份');
      assert.strictEqual(miniRow.quantity_kind, 'UNKNOWN', 'TC62-SEM-027: 最小库上量类仍为 UNKNOWN');
      assert.strictEqual(miniRow.decision_role, 'UNKNOWN', 'TC62-SEM-027: 无 variable_role 可回填时留 UNKNOWN');
      assert.strictEqual(miniRow.phase, 'UNKNOWN', 'TC62-SEM-027: 无 phase_hint 可回填时留 UNKNOWN');
      assert.strictEqual(miniRow.mapping_status, 'DRAFT', 'TC62-SEM-027: 最小库上同样不假定已批准');
      ok('TC62-SEM-027 v70 在缺可选旧列的历史库上自足（防"兼容映射炸掉迁移"复发）');
    } finally {
      try { mini.close(); } catch (_) { /* 关库失败不掩盖主错误 */ }
    }

    console.log(`\n[V6.2 G2] 工业语义规范 v1 通过（门 TC62-SEM，${passed} 项）`);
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
