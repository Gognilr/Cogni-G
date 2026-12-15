'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Database = require('better-sqlite3');
const { app } = require('electron');
const { queryAttentionOutstanding } = require('../dist/services/attention-query-service');

function testAttentionSqlPagination() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY, task_code TEXT, task_name TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0, creator_user_id INTEGER
    );
    CREATE TABLE recommendations (
      id INTEGER PRIMARY KEY, task_id INTEGER, goal_text TEXT, action_target_name TEXT,
      expert_decision_status TEXT, block_reason TEXT, physics_check_passed INTEGER,
      self_check_flag INTEGER, verification_verdict TEXT, created_at TEXT
    );
    CREATE TABLE attention_acks (
      finding_key TEXT PRIMARY KEY, ack_state TEXT, ack_user_name TEXT
    );
  `);
  const task = db.prepare('INSERT INTO analysis_tasks VALUES (?, ?, ?, 0, ?)');
  task.run(1, 'T-U14-A', '用户一任务', 1);
  task.run(2, 'T-U14-B', '用户二任务', 2);
  task.run(3, 'T-U14-X', '归档任务', 1);
  db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=3').run();

  const rec = db.prepare(`INSERT INTO recommendations
    (id, task_id, goal_text, action_target_name, expert_decision_status, block_reason,
     physics_check_passed, self_check_flag, verification_verdict, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let id = 1; id <= 15; id++) {
    const taskId = id <= 12 ? 1 : (id <= 14 ? 2 : 3);
    const critical = id <= 7;
    const high = id >= 8 && id <= 10;
    rec.run(id, taskId, `目标${id}`, `字段${id}`, 'pending', critical ? 'blocked' : null,
      critical ? 0 : 1, high ? 1 : 0, high ? 'contradicted' : null,
      `2026-07-${String(id).padStart(2, '0')} 12:00:00`);
  }
  db.prepare("INSERT INTO attention_acks VALUES ('rec:2','muted','甲')").run();
  db.prepare("INSERT INTO attention_acks VALUES ('rec:8','acknowledged','乙')").run();

  const userPage1 = queryAttentionOutstanding(db, { id: 1, role: 'user' }, { limit: 5, offset: 0 });
  assert.strictEqual(userPage1.findings.length, 5, '第一页必须由 SQL LIMIT 截断');
  assert.strictEqual(userPage1.total, 11, '普通用户总数应排除静默项、他人任务和归档任务');
  assert.deepStrictEqual(userPage1.findings.map((x) => x.findingKey), ['rec:7', 'rec:6', 'rec:5', 'rec:4', 'rec:3']);
  assert.deepStrictEqual(userPage1.counts, { total: 10, critical: 6, high: 2, medium: 2, muted: 1 });

  const userPage2 = queryAttentionOutstanding(db, { id: 1, role: 'user' }, { limit: 5, offset: 5 });
  assert.deepStrictEqual(userPage2.findings.map((x) => x.findingKey), ['rec:1', 'rec:10', 'rec:9', 'rec:8', 'rec:12']);

  const highOnly = queryAttentionOutstanding(db, { id: 1, role: 'user' }, {
    limit: 5, offset: 0, severity: 'high', showMuted: false,
  });
  assert.strictEqual(highOnly.total, 3, '严重度必须在分页前过滤');
  assert(highOnly.findings.every((x) => x.severity === 'high'));

  const openHigh = queryAttentionOutstanding(db, { id: 1, role: 'user' }, {
    limit: 5, severity: 'high', outstandingOnly: true,
  });
  assert.strictEqual(openHigh.total, openHigh.counts.high);
  assert.deepStrictEqual(openHigh.findings.map(row => row.findingKey), ['rec:10','rec:9']);
  const openTail = queryAttentionOutstanding(db, { id: 1, role: 'user' }, {
    limit: 5, offset: 5, outstandingOnly: true,
  });
  assert.strictEqual(openTail.total, 10);
  assert.deepStrictEqual(openTail.findings.map(row => row.findingKey), ['rec:1','rec:10','rec:9','rec:12','rec:11']);

  const adminMuted = queryAttentionOutstanding(db, { id: 99, role: 'admin' }, {
    limit: 1000, offset: -9, severity: 'invalid', showMuted: true,
  });
  assert.strictEqual(adminMuted.limit, 100, 'limit 必须钳制到上限');
  assert.strictEqual(adminMuted.offset, 0, '负 offset 必须归一化');
  assert.strictEqual(adminMuted.total, 14, '管理员可见未归档任务且 showMuted 生效');
  assert(adminMuted.findings.some((x) => x.findingKey === 'rec:2' && x.ackState === 'muted'));

  const invalid = queryAttentionOutstanding(db, { id: 1, role: 'user' }, { limit: 'x', offset: 'x' });
  assert.strictEqual(invalid.limit, 20);
  assert.strictEqual(invalid.offset, 0);
  db.close();
}

function testDictionaryDrawerWidths() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
  const constants = [
    '_PG_DICT_DRAWER_MAX_WIDTH', '_PG_DICT_DRAWER_MIN_WIDTH', '_PG_DICT_NAV_WIDTH',
    '_PG_DICT_DRAWER_MIN_CANVAS_WIDTH', '_PG_DICT_VIEWPORT_GUTTER',
  ].map((name) => {
    const match = source.match(new RegExp(`var ${name} = \\d+;`));
    assert(match, `缺少布局常量 ${name}`);
    return match[0];
  }).join('\n');
  const fn = source.match(/function _pgDictDrawerWidth\(\) \{[\s\S]*?\n\}/);
  assert(fn, '缺少字典抽屉宽度函数');
  const context = { window: { innerWidth: 1366 } };
  vm.runInNewContext(`${constants}\n${fn[0]}`, context);
  assert.strictEqual(context._pgDictDrawerWidth(), 610, '1366px 必须扣除导航、500px 画布和余量');
  context.window.innerWidth = 1920;
  assert.strictEqual(context._pgDictDrawerWidth(), 1080, '1920px 应扩展到表格可读上限');
  context.window.innerWidth = 1440;
  assert.strictEqual(context._pgDictDrawerWidth(), 684, '1440px 必须保留导航和画布空间');
}

app.whenReady().then(() => {
  testAttentionSqlPagination();
  testDictionaryDrawerWidths();
  console.log('V5.9 U14/U21 runtime: PASS');
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
