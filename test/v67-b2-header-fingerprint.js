'use strict';

/*
 * V6.7 B2 · 表头强指纹「就地认领」专项门（TC67-B2-HEADER-FINGERPRINT）
 *
 * ── 守的是什么能力 ───────────────────────────────────────────────────────
 * 首客生产环境验收 D3f 实测：同一份 DCS 文件反复导入，阻断原因三次演进，最后卡死在
 * 「缺少与当前表头一致的强指纹」。根因不是校验太严，而是
 * **`source_profiles.header_fingerprint_sha256` 全系统没有任何界面能写进去**：
 * 「登记新来源」向导没有这个字段 ⇒ 恒为 NULL ⇒ `matchSourceProfile()` 恒定
 * 落到 `FINGERPRINT_REQUIRED` ⇒ 新客户永远导不进第一份数据。
 *
 * 本门守三件事，缺一则这条路会重新烂掉：
 *   ① 指纹算法必须是来源档案域的那一个（见下「三函数陷阱」）；
 *   ② 渲染层不得注入指纹（否则"强指纹"退化成一句空话）；
 *   ③ NULL → 具体值确实能把 FINGERPRINT_REQUIRED 变成 MATCHED（能力本身）。
 *
 * ── 三函数陷阱（改这块之前务必读）─────────────────────────────────────────
 * 仓库里有三个都叫"表头签名"的函数，域串与规范化各不相同，**用错不会报错，只会
 * 永远匹配不上**：
 *   · computeAutomaticMappingHeaderFingerprint（automatic-mapping-decision-service）
 *       域 'mapping.header-fingerprint'，NFKC+trim，**保序**，裸 64 位十六进制
 *       —— 这是 `source_profiles.header_fingerprint_sha256` 唯一正确的算法，
 *          因为该列上有 length=64 且非十六进制字符禁入的 CHECK。
 *   · historianImportService.computeHeaderSig（有 IPC 出口，最容易被顺手拿来用）
 *       域 'historian.mapping-header-signature'，lowercase + **排序**，semanticHashRef
 *   · computeHandoverHeaderSignature（handover-template-service）
 *       域 'handover.template-header-signature'，同样 **排序**
 * 后两者排序，意味着列序不同的两份表头会被判成同一份；且 semanticHashRef 不是裸摘要，
 * 写进该列会直接被 CHECK 拒。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const ipcSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'source-profile.ts'), 'utf8');
const preloadSource = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const panelSource = fs.readFileSync(
  path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');

/** 去掉注释后再断言——被测文件的注释里会出现反面写法，断言匹配到注释就是恒真。 */
function executable(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(line => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
}

// ════ 第一组：静态契约 ═══════════════════════════════════════════════════

// B2-1 渲染层请求体刻意不含指纹字段。
{
  const block = ipcSource.match(/const BindHeaderFingerprintRequestSchema = z\.object\(\{[\s\S]*?\}\)\.strict\(\);/);
  assert(block, 'B2-1：未找到 BindHeaderFingerprintRequestSchema');
  assert(!/header_fingerprint_sha256/.test(block[0]),
    'B2-1：渲染层请求体不得包含 header_fingerprint_sha256——指纹一旦可由渲染进程传入，'
    + '"强指纹"就只是个可被伪造的字符串，整条来源匹配链失去意义');
  ok();
}

// B2-2 指纹取自主进程本次解析出的决策计划，不取任何调用方入参。
{
  const exec = executable(ipcSource);
  assert(/header_fingerprint_sha256:\s*plan\.header_fingerprint_sha256/.test(exec),
    'B2-2：认领时必须使用 plan.header_fingerprint_sha256（主进程本次真实解析的结果）');
  assert(/historianImportService\.previewFile\(/.test(exec),
    'B2-2：认领前必须由主进程自己重新解析该文件');
  ok();
}

// B2-3 三道前置齐全：计划存在 / 未选出档案 / 目标档案在候选内。
{
  const exec = executable(ipcSource);
  assert(/if \(plan\.source_profile\)/.test(exec), 'B2-3：缺「已能唯一匹配则不必认领」前置');
  assert(/source_profile_candidates\.find\(/.test(exec), 'B2-3：缺「目标档案必须在本次候选内」前置');
  assert(/if \(!candidate\)/.test(exec), 'B2-3：候选未命中时必须拒绝');
  ok();
}

// B2-4 写操作仍走管理员 + Capability Token，未因"体验优化"被放行。
{
  const handler = ipcSource.match(/ipcMain\.handle\('sourceProfile:bindHeaderFingerprint'[\s\S]*?\n  \}\);/);
  assert(handler, 'B2-4：未找到 bindHeaderFingerprint handler');
  assert(/requireAdminWrite\(ctx, capabilityToken\)/.test(handler[0]),
    'B2-4：认领表头是写操作，必须与 saveDraft/publish 同口径要求管理员 + Capability Token');
  ok();
}

// B2-5 preload 已登记，渲染层确有消费点（防"接了后端没接前端"，K1 犯过一次）。
{
  assert(/sourceProfile:bindHeaderFingerprint/.test(preloadSource), 'B2-5：preload 未登记该通道');
  assert(/window\.api\.sourceProfile\.bindHeaderFingerprint\(/.test(panelSource),
    'B2-5：渲染层没有任何消费点——后端修好但用户依然点不到，等于没修');
  ok();
}

// B2-6 渲染层调用不传指纹。
{
  const call = panelSource.match(/window\.api\.sourceProfile\.bindHeaderFingerprint\(\{[\s\S]*?\}, token\)/);
  assert(call, 'B2-6：未找到渲染层调用');
  assert(!/header_fingerprint/.test(call[0]), 'B2-6：渲染层调用不得携带指纹');
  ok();
}

// B2-7 阻断解除面板按 reason.code 给出就地认领入口，而不是继续把人赶去别的页面。
{
  assert(/codes\.SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED/.test(panelSource),
    'B2-7：解除面板必须按 reason.code 判定，不得匹配中文文案');
  assert(/action: 'op\.bindFingerprint'/.test(panelSource), 'B2-7：缺就地认领按钮');
  ok();
}

// B2-8 三函数陷阱：来源档案域只能用 computeAutomaticMappingHeaderFingerprint。
{
  const decisionSource = fs.readFileSync(
    path.join(root, 'src', 'services', 'automatic-mapping-decision-service.ts'), 'utf8');
  assert(/export function computeAutomaticMappingHeaderFingerprint/.test(decisionSource),
    'B2-8：来源档案域指纹算法入口消失');
  assert(!/computeHeaderSig|computeHandoverHeaderSignature/.test(executable(ipcSource)),
    'B2-8：来源档案认领链路上出现了另外两个"表头签名"函数之一——它们排序后再摘要，'
    + '列序不同的表头会被判成同一份，且不是裸 64 位十六进制、写进该列会被 CHECK 拒');
  ok();
}

// ════ 第二组：治理语义（真实 SQLite，复用 v61-b6 的权威 DDL）═════════════

const { SourceProfileService, SourceProfileError } =
  require(path.join(root, 'dist', 'services', 'source-profile-service'));
const { computeAutomaticMappingHeaderFingerprint, AutomaticMappingDecisionService } =
  require(path.join(root, 'dist', 'services', 'automatic-mapping-decision-service'));

/** 从 v61-b6 抽取 source_profiles 的权威建表语句，避免本门自带一份会漂移的副本。 */
function governanceDdl() {
  const src = fs.readFileSync(path.join(root, 'test', 'v61-b6-source-profile.js'), 'utf8');
  const matched = src.match(/const SOURCE_SCHEMA_DDL = `([\s\S]*?)`;/);
  // fail-closed：抽不到就红，绝不退化成"跳过本组"的假绿。
  assert(matched && matched[1].includes('CREATE TABLE source_profiles'),
    'B2 夹具：无法从 v61-b6-source-profile.js 抽取 SOURCE_SCHEMA_DDL');
  return matched[1];
}

const actor = { userId: 7, operatorName: 'B2 管理员' };
const uuid = suffix => `22222222-2222-4222-8222-${String(suffix).padStart(12, '0')}`;

function governanceHarness() {
  const db = new Database(':memory:');
  db.exec(governanceDdl());
  db.prepare('INSERT INTO process_defs(process_code) VALUES (?)').run('PROC-A');
  const audits = [];
  const service = new SourceProfileService(db, { write(event) { audits.push(event); } });
  return { db, service, audits };
}

function seedApproved(db, id, fingerprint) {
  db.prepare(`INSERT INTO source_profiles (
    profile_id, version, revision, source_system_code, source_system_name, plant_code, unit_code,
    process_code, equipment_report_id, file_name_regex, sheet_name, adapter_kind, layout,
    header_row, unit_row, header_fingerprint_sha256, default_timezone, quality_code_json,
    unit_convention_json, applicable_scope, status, current_mapping_revision,
    created_by_user_id, created_by_name, created_at, updated_at
  ) VALUES (?,1,1,'DCS-A','DCS A','PLANT-1','UNIT-1','PROC-A',NULL,'^DCS_[0-9]{8}\\.csv$',
            NULL,'csv','wide',1,NULL,?,'Asia/Shanghai','{}','{}',NULL,'approved',1,
            7,'B2 管理员','2026-09-13T00:00:00.000Z','2026-09-13T00:00:00.000Z')`)
    .run(id, fingerprint);
}

const FP_A = computeAutomaticMappingHeaderFingerprint(['时间', 'TIC-100', 'PI-201']);
const FP_B = computeAutomaticMappingHeaderFingerprint(['时间', 'PI-201', 'TIC-100']);

// B2-9 指纹保序：换列序就是另一份表头（这正是排序型签名函数会判错的地方）。
{
  assert.notStrictEqual(FP_A, FP_B, 'B2-9：来源档案指纹必须保序，列序不同即不同表头');
  assert(/^[0-9a-f]{64}$/.test(FP_A), 'B2-9：必须是裸 64 位十六进制，否则违反列上的 CHECK');
  ok();
}

// B2-10 NULL → 具体值：落库、revision 递增、审计留痕。
{
  const h = governanceHarness();
  const id = uuid('1');
  seedApproved(h.db, id, null);
  const view = h.service.bindHeaderFingerprint(
    { profile_id: id, version: 1, header_fingerprint_sha256: FP_A }, actor);
  assert.strictEqual(view.header_fingerprint_sha256, FP_A, 'B2-10：指纹未落库');
  assert.strictEqual(view.revision, 2, 'B2-10：revision 必须递增');
  const row = h.db.prepare('SELECT header_fingerprint_sha256 FROM source_profiles WHERE profile_id=?').get(id);
  assert.strictEqual(row.header_fingerprint_sha256, FP_A, 'B2-10：数据侧未落库');
  const audit = h.audits.find(e => e.actionCode === 'SOURCE_PROFILE_HEADER_FINGERPRINT_BOUND');
  assert(audit, 'B2-10：能力边界被改变必须留痕（L5b 许可证零审计就是反面教材）');
  assert.strictEqual(audit.detail.header_fingerprint_sha256, FP_A, 'B2-10：审计未记录认领的指纹');
  assert.strictEqual(audit.actor.operatorName, 'B2 管理员', 'B2-10：审计未记录操作者');
  h.db.close();
  ok();
}

// B2-11 同指纹重复认领 = 天然幂等，不制造"第二次点就报错"的假故障。
{
  const h = governanceHarness();
  const id = uuid('2');
  seedApproved(h.db, id, null);
  h.service.bindHeaderFingerprint({ profile_id: id, version: 1, header_fingerprint_sha256: FP_A }, actor);
  const again = h.service.bindHeaderFingerprint(
    { profile_id: id, version: 1, header_fingerprint_sha256: FP_A }, actor);
  assert.strictEqual(again.revision, 2, 'B2-11：重复认领不得再次递增 revision');
  assert.strictEqual(
    h.audits.filter(e => e.actionCode === 'SOURCE_PROFILE_HEADER_FINGERPRINT_BOUND').length, 1,
    'B2-11：重复认领不得重复写审计');
  h.db.close();
  ok();
}

// B2-12 改写已有指纹 = 政策变更，必须拒绝并指出正路。
{
  const h = governanceHarness();
  const id = uuid('3');
  seedApproved(h.db, id, FP_A);
  assert.throws(
    () => h.service.bindHeaderFingerprint(
      { profile_id: id, version: 1, header_fingerprint_sha256: FP_B }, actor),
    error => error instanceof SourceProfileError
      && error.errorCode === 'SOURCE_PROFILE_FINGERPRINT_ALREADY_BOUND'
      && /派生新版本/.test(error.message),
    'B2-12：改写已有指纹必须被拒，且提示必须是人话、给出正路');
  h.db.close();
  ok();
}

// B2-13 draft 状态不得认领（匹配只发生在 approved 上）。
{
  const h = governanceHarness();
  const id = uuid('4');
  seedApproved(h.db, id, null);
  h.db.prepare("UPDATE source_profiles SET status='draft' WHERE profile_id=?").run(id);
  assert.throws(
    () => h.service.bindHeaderFingerprint(
      { profile_id: id, version: 1, header_fingerprint_sha256: FP_A }, actor),
    error => error instanceof SourceProfileError && error.errorCode === 'SOURCE_PROFILE_STATE_INVALID',
    'B2-13：draft 档案不得认领表头');
  h.db.close();
  ok();
}

// B2-14 非法指纹形态被 schema 拒（列上的 CHECK 不该是最后一道防线）。
{
  const h = governanceHarness();
  const id = uuid('5');
  seedApproved(h.db, id, null);
  for (const bad of ['', 'not-a-hash', 'A'.repeat(63), 'z'.repeat(64)]) {
    assert.throws(
      () => h.service.bindHeaderFingerprint(
        { profile_id: id, version: 1, header_fingerprint_sha256: bad }, actor),
      `B2-14：非法指纹 ${JSON.stringify(bad)} 未被拒`);
  }
  h.db.close();
  ok();
}

// ════ 第三组：能力本身——认领之后阻断确实消失 ═══════════════════════════

/** 从 v61-b7 抽取决策引擎夹具 DDL，同样 fail-closed。 */
function decisionDdl() {
  const src = fs.readFileSync(path.join(root, 'test', 'v61-b7-automatic-mapping.js'), 'utf8');
  const matched = src.match(/const DDL = `([\s\S]*?)`;/);
  assert(matched && matched[1].includes('CREATE TABLE source_profiles'),
    'B2 夹具：无法从 v61-b7-automatic-mapping.js 抽取 DDL');
  return matched[1];
}

const HEADERS = ['TIC-100', 'PI-201'];
const DECISION_FP = computeAutomaticMappingHeaderFingerprint(HEADERS);
const DECISION_ID = uuid('9');

function decisionHarness(fingerprint) {
  const db = new Database(':memory:');
  db.exec(decisionDdl());
  db.prepare(`INSERT INTO field_dictionary
    (field_code,field_name,unit,standard_field_type,process_code,aliases_json)
    VALUES ('temp_a','反应器温度','c','temperature','PROC-A',?)`).run(JSON.stringify(['TIC-100']));
  db.prepare(`INSERT INTO source_profiles
    (profile_id,version,process_code,source_system_code,source_system_name,plant_code,unit_code,
     file_name_regex,sheet_name,adapter_kind,layout,header_row,header_fingerprint_sha256,
     current_mapping_revision,status)
    VALUES (?,1,'PROC-A','DCS-A','DCS A','PLANT-1','UNIT-1','^DCS_[0-9]{8}\\.csv$',
            NULL,'csv','wide',1,?,0,'approved')`).run(DECISION_ID, fingerprint);
  return { db, service: new AutomaticMappingDecisionService(db) };
}

function previewInput() {
  return {
    file_name: 'DCS_20260601.csv',
    process_code: 'PROC-A',
    adapter_kind: 'csv',
    layout: 'wide',
    sheet_name: null,
    header_row: 1,
    source_system_code: 'DCS-A',
    plant_code: 'PLANT-1',
    unit_code: 'UNIT-1',
    headers: HEADERS,
    columns: HEADERS.map(tag => ({ raw_tag: tag, source_unit: 'c', sample_values: [1, 2] })),
  };
}

// B2-15 认领前：档案元数据全对得上，却因指纹为 NULL 选不出来——这就是首客卡死的现场。
{
  const h = decisionHarness(null);
  const plan = h.service.buildPlan(previewInput());
  assert.strictEqual(plan.source_profile, null, 'B2-15：指纹为 NULL 时不应选出来源档案');
  assert.strictEqual(plan.source_profile_candidates.length, 1,
    'B2-15：元数据候选应恰为 1（说明卡点确实只在指纹上）');
  assert(plan.decisions.some(d => d.reason.code === 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED'),
    'B2-15：应给出 SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED 原因码');
  assert.strictEqual(plan.header_fingerprint_sha256, DECISION_FP,
    'B2-15：计划携带的指纹必须就是来源档案域算法的结果——认领链路正是取这个值');
  h.db.close();
  ok();
}

// B2-16 认领后：同一份文件立刻匹配到该档案，阻断原因消失。
{
  const h = decisionHarness(DECISION_FP);
  const plan = h.service.buildPlan(previewInput());
  assert(plan.source_profile, 'B2-16：认领后必须能选出来源档案');
  assert.strictEqual(plan.source_profile.profile_id, DECISION_ID, 'B2-16：选中的档案不对');
  assert(!plan.decisions.some(d => d.reason.code === 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED'),
    'B2-16：认领后不得再出现强指纹阻断');
  h.db.close();
  ok();
}

// B2-17 用错算法就是白认领：列序颠倒的指纹依然必须匹配不上。
{
  // 排序型签名函数对两种列序会给出同一个值；若有人用它来认领，
  // 落库的值对当前表头就是错的。这条一旦变绿，说明指纹已形同虚设。
  const h = decisionHarness(computeAutomaticMappingHeaderFingerprint([...HEADERS].reverse()));
  const plan = h.service.buildPlan(previewInput());
  assert.strictEqual(plan.source_profile, null,
    'B2-17：指纹与当前表头不一致时不得匹配');
  h.db.close();
  ok();
}

console.log(`TC67-B2 通过：${passed}/17`);
