'use strict';

/*
 * V6.7 K9 · 映射字段问题一次报全门（TC67-K9-MAPPING-FIELD-ERRORS）
 *
 * ── 现场实测出来的摩擦 ───────────────────────────────────────────────────
 * 首客验收发布映射版本时被拒，提示只有一句：
 *   「字段尚未绑定当前工艺图谱：fcc_raw_rm_fcc_vgo_amount」
 * 而实际情况是**同一批里有 9 个字段都没绑图谱**（随包 FCC 包登记 29 个字段却只绑了 20 个，
 * 没绑的全是物料流量与能耗计量）。原实现在循环里遇到第一条就抛，
 * 于是用户要**发布 9 次**、每次只被告知一个名字，才能拼出全貌。
 *
 * 一次报全不是"体验优化"：它决定了用户能不能判断"这是我填错了，还是这套工艺资产本来就缺"。
 * 只报一个的时候，人会以为是自己手滑；报全 9 个、而且全是流量与能耗类，
 * 人一眼就能看出是工艺图谱少绑了一整类测点。
 *
 * ── 边界 ─────────────────────────────────────────────────────────────────
 * 只合并"同一类、可并列列出"的三种字段问题（字典缺失 / 跨工艺 / 未绑图谱）。
 * legacy 归属那几类校验各自的修法不同，仍逐条抛——混在一句里反而看不懂。
 * `K9-5` 守住"不得把错误码合并掉"：三类必须各自保留自己的 errorCode。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const { SourceProfileService, SourceProfileError } =
  require(path.join(root, 'dist', 'services', 'source-profile-service'));

/** 复用 v61-b6 的权威 DDL，抽不到即红（不退化成"跳过本门"的假绿）。 */
function ddl() {
  const src = fs.readFileSync(path.join(root, 'test', 'v61-b6-source-profile.js'), 'utf8');
  const matched = src.match(/const SOURCE_SCHEMA_DDL = `([\s\S]*?)`;/);
  assert(matched && matched[1].includes('CREATE TABLE source_profiles'),
    'K9 夹具：无法从 v61-b6-source-profile.js 抽取 SOURCE_SCHEMA_DDL');
  return matched[1];
}

const actor = { userId: 7, operatorName: 'K9 管理员' };
let keySeq = 0;
const key = prefix => `${prefix}-k9-${String(++keySeq).padStart(6, '0')}`;

function harness() {
  const db = new Database(':memory:');
  db.exec(ddl());
  require('./helpers/rebind-queue-fixture')(db);
  db.prepare('INSERT INTO process_defs(process_code) VALUES (?)').run('PROC-A');
  db.prepare('INSERT INTO process_defs(process_code) VALUES (?)').run('PROC-B');
  db.prepare('INSERT INTO cp_graph_nodes(node_id,process_code) VALUES (?,?)').run('node-a', 'PROC-A');
  // 绑定的字段（可正常发布）
  db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run('bound_a', 'PROC-A');
  db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)').run('node-a', 'bound_a');
  // 未绑图谱的三个字段——对应现场那 9 个
  for (const code of ['unbound_1', 'unbound_2', 'unbound_3']) {
    db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run(code, 'PROC-A');
  }
  // 属于别的工艺的两个字段
  for (const code of ['other_1', 'other_2']) {
    db.prepare('INSERT INTO field_dictionary(field_code,process_code) VALUES (?,?)').run(code, 'PROC-B');
  }
  const service = new SourceProfileService(db, { write() {} });
  return { db, service };
}

function definition() {
  return {
    source_system_code: 'DCS-A',
    source_system_name: 'DCS A',
    plant_code: null,
    unit_code: null,
    process_code: 'PROC-A',
    equipment_report_id: null,
    file_name_regex: '^DCS_[0-9]{8}\\.csv$',
    sheet_name: null,
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    unit_row: null,
    header_fingerprint_sha256: null,
    default_timezone: 'Asia/Shanghai',
    quality_code_convention: {},
    unit_convention: {},
    applicable_scope: null,
  };
}

function approvedProfile(service) {
  const draft = service.saveDraft({ idempotency_key: key('draft'), profile: definition() }, actor);
  return service.publish(
    { idempotency_key: key('pub'), profile_id: draft.profile_id, version: 1, expected_revision: draft.revision },
    actor);
}

function publishMappings(service, profile, mappings) {
  return service.publishMappingRevision({
    idempotency_key: key('map'),
    profile_id: profile.profile_id,
    profile_version: 1,
    process_code: 'PROC-A',
    expected_mapping_revision: 0,
    mappings,
  }, actor);
}

function caught(fn) {
  try { fn(); } catch (error) { return error; }
  assert.fail('K9：预期抛错却成功了');
}

// K9-1 三个未绑图谱的字段必须在**同一条**消息里全部点名。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const error = caught(() => publishMappings(h.service, profile, [
    { raw_tag: 'A', field_code: 'bound_a' },
    { raw_tag: 'B', field_code: 'unbound_1' },
    { raw_tag: 'C', field_code: 'unbound_2' },
    { raw_tag: 'D', field_code: 'unbound_3' },
  ]));
  assert(error instanceof SourceProfileError, 'K9-1：应抛 SourceProfileError');
  assert.strictEqual(error.errorCode, 'SOURCE_MAPPING_FIELD_UNBOUND', 'K9-1：错误码不对');
  for (const code of ['unbound_1', 'unbound_2', 'unbound_3']) {
    assert(error.message.includes(code),
      `K9-1：消息里缺 ${code}——只报第一个会让人发布 N 次才拼出全貌：${error.message}`);
  }
  assert(!error.message.includes('bound_a'), 'K9-1：正常字段不该被点名');
  h.db.close();
  ok();
}

// K9-2 消息里必须给出数量，让人一眼看出规模（9 个和 1 个是完全不同的判断）。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const error = caught(() => publishMappings(h.service, profile, [
    { raw_tag: 'B', field_code: 'unbound_1' },
    { raw_tag: 'C', field_code: 'unbound_2' },
    { raw_tag: 'D', field_code: 'unbound_3' },
  ]));
  assert(/3/.test(error.message), `K9-2：消息未给出数量：${error.message}`);
  h.db.close();
  ok();
}

// K9-3 未绑图谱的提示必须说清去哪修，不能只陈述事实（J8 的老毛病）。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const error = caught(() => publishMappings(h.service, profile,
    [{ raw_tag: 'B', field_code: 'unbound_1' }]));
  assert(/工艺组态|节点/.test(error.message),
    `K9-3：提示没说去哪补绑定：${error.message}`);
  h.db.close();
  ok();
}

// K9-4 字典缺失与跨工艺两类同样一次报全。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const missing = caught(() => publishMappings(h.service, profile, [
    { raw_tag: 'A', field_code: 'ghost_1' },
    { raw_tag: 'B', field_code: 'ghost_2' },
  ]));
  assert.strictEqual(missing.errorCode, 'SOURCE_MAPPING_FIELD_NOT_FOUND', 'K9-4：字典缺失错误码不对');
  assert(missing.message.includes('ghost_1') && missing.message.includes('ghost_2'),
    `K9-4：字典缺失未一次报全：${missing.message}`);

  const cross = caught(() => publishMappings(h.service, profile, [
    { raw_tag: 'A', field_code: 'other_1' },
    { raw_tag: 'B', field_code: 'other_2' },
  ]));
  assert.strictEqual(cross.errorCode, 'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT', 'K9-4：跨工艺错误码不对');
  assert(cross.message.includes('other_1') && cross.message.includes('other_2'),
    `K9-4：跨工艺未一次报全：${cross.message}`);
  h.db.close();
  ok();
}

// K9-5 三类不得被合并成一个笼统错误码——原因码是下游判断依据，不是给人看的文案。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const codes = new Set([
    caught(() => publishMappings(h.service, profile, [{ raw_tag: 'A', field_code: 'ghost_1' }])).errorCode,
    caught(() => publishMappings(h.service, profile, [{ raw_tag: 'A', field_code: 'other_1' }])).errorCode,
    caught(() => publishMappings(h.service, profile, [{ raw_tag: 'A', field_code: 'unbound_1' }])).errorCode,
  ]);
  assert.strictEqual(codes.size, 3, `K9-5：三类字段问题的错误码被合并了：${[...codes].join(',')}`);
  h.db.close();
  ok();
}

// K9-6 全部字段合法时必须正常发布（别把门修成"永远报错"）。
{
  const h = harness();
  const profile = approvedProfile(h.service);
  const result = publishMappings(h.service, profile, [{ raw_tag: 'A', field_code: 'bound_a' }]);
  assert.strictEqual(result.mapping_revision, 1, 'K9-6：合法映射未能发布');
  h.db.close();
  ok();
}

console.log(`TC67-K9 通过：${passed}/6`);
