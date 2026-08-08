'use strict';
/**
 * TC64-ATTENTION-BULK —— V6.4 B4：汇聚中心按筛选真批量确认
 *
 * ①构造 > 1 页待办，走一次批量确认后 `counts.total === 0`（旧实现只处理当前页，必然失败）；
 * ②无权限的 recommendation 必须被拒且不产生 ack 行，批量不是跳过 ACL 的理由；
 * ③已归档任务下的未处理发现不得计入徽标口径。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const database = require(path.join(root, 'dist', 'main', 'database'));
const svc = require(path.join(root, 'dist', 'services', 'attention-query-service'));

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

const PAGE_LIMIT = 20;
const TOTAL_FINDINGS = 47;   // 明确 > 1 页（默认 limit 20）

function seed(db) {
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
              VALUES (900, 'tc64_owner', 'TC64 负责人', 'x', 'operator', 1)`).run();
  db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active)
              VALUES (901, 'tc64_other', 'TC64 他人', 'x', 'operator', 1)`).run();

  const insTask = db.prepare(`INSERT INTO analysis_tasks
      (id, task_code, task_name, task_type, process_code, creator_name, creator_user_id, target_summary, is_archived, created_at)
      VALUES (?, ?, ?, '工艺优化', 'needle_coke', 'TC64', ?, '批量确认探针', ?, datetime('now'))`);
  insTask.run(9001, 'TC64-BULK-A', 'B4 多页待办任务', 900, 0);
  insTask.run(9002, 'TC64-BULK-B', 'B4 他人任务', 901, 0);
  insTask.run(9003, 'TC64-BULK-ARCH', 'B4 已归档任务', 900, 1);

  let recSeq = 0;
  const insRec = db.prepare(`INSERT INTO recommendations
      (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
       action_target_type, action_target_code, action_target_name, action_direction,
       expert_decision_status, physics_check_passed, created_at)
      VALUES (?, ?, 'process', 'yield', ?, 'metric', 'TC64_M', 'TC64 测点', 'increase',
              'pending', 1, datetime('now'))`);
  const addRec = (taskId, text) => insRec.run(taskId, `TC64-REC-${++recSeq}`, text);
  for (let i = 0; i < TOTAL_FINDINGS; i++) addRec(9001, `待办 ${i}`);
  addRec(9002, '他人任务的待办');
  addRec(9003, '已归档任务的待办');
}

function recIdsOf(db, taskId) {
  return db.prepare('SELECT id FROM recommendations WHERE task_id = ? ORDER BY id').all(taskId).map(r => r.id);
}

async function main() {
  database.initDatabase(':memory:');
  const db = database.getDatabase();
  seed(db);

  const owner = { id: 900, role: 'operator' };
  // 与主进程一致的 ACL 替身：只允许本人创建的任务下的建议。
  const assertWritable = (recId) => {
    const row = db.prepare(`SELECT t.creator_user_id AS uid FROM recommendations r
                            JOIN analysis_tasks t ON t.id = r.task_id WHERE r.id = ?`).get(recId);
    if (!row || row.uid !== owner.id) throw new Error('ENTITY_ACCESS_DENIED');
  };

  // ── ③ 徽标口径：已归档任务的发现不得计入 ────────────────────────────────
  check('已归档任务下的未处理发现不计入徽标口径', () => {
    const before = svc.queryAttentionOutstanding(db, owner, {});
    assert.strictEqual(before.counts.total, TOTAL_FINDINGS,
      `徽标口径应只含活跃任务下本人可见的 ${TOTAL_FINDINGS} 条，实际 ${before.counts.total}`);
    const archivedIds = recIdsOf(db, 9003);
    assert.strictEqual(archivedIds.length, 1, '夹具应含 1 条归档任务发现');
    const keys = before.findings.map(f => f.findingKey);
    assert.ok(!keys.includes(`rec:${archivedIds[0]}`), '归档任务的发现不得出现在列表里');
  });

  check('待办确实超过一页（否则本门测不出旧缺陷）', () => {
    const first = svc.queryAttentionOutstanding(db, owner, {});
    assert.strictEqual(first.findings.length, PAGE_LIMIT, `首页应满 ${PAGE_LIMIT} 条`);
    assert.ok(first.counts.total > PAGE_LIMIT, '总待办必须多于一页');
  });

  // ── ① 一次批量确认后归零 ────────────────────────────────────────────────
  check('一次批量确认后当前筛选归零', () => {
    const res = svc.bulkAckAttention(db, owner, {}, assertWritable);
    assert.strictEqual(res.acked, TOTAL_FINDINGS,
      `应确认 ${TOTAL_FINDINGS} 条（不是一页 ${PAGE_LIMIT} 条），实际 ${res.acked}`);
    const after = svc.queryAttentionOutstanding(db, owner, {});
    assert.strictEqual(after.counts.total, 0, `确认后徽标口径应为 0，实际 ${after.counts.total}`);
  });

  check('批量确认落的是 acknowledged 且归属服务端权威', () => {
    const rows = db.prepare("SELECT ack_state, ack_user_id, ack_user_name FROM attention_acks").all();
    assert.strictEqual(rows.length, TOTAL_FINDINGS, `应恰好 ${TOTAL_FINDINGS} 行 ack`);
    for (const r of rows) {
      assert.strictEqual(r.ack_state, 'acknowledged');
      assert.strictEqual(r.ack_user_id, 900, 'ack 归属必须是服务端会话用户');
      assert.strictEqual(r.ack_user_name, 'TC64 负责人', 'ack 用户名必须服务端取，不信渲染层');
    }
  });

  // ── ② 无权限条目被拒且不落行 ────────────────────────────────────────────
  check('无权限的发现被拒且不产生 ack 行', () => {
    // 让 owner 看得见他人任务：用 admin 口径取出候选，再以 owner 的 ACL 执行批量。
    const adminActor = { id: 900, role: 'admin' };
    const otherIds = recIdsOf(db, 9002);
    assert.strictEqual(otherIds.length, 1, '夹具应含 1 条他人任务发现');
    const res = svc.bulkAckAttention(db, adminActor, {}, assertWritable);
    assert.strictEqual(res.denied, 1, `应有 1 条因无权限被拒，实际 ${res.denied}`);
    assert.ok(res.deniedFindingKeys.includes(`rec:${otherIds[0]}`), '被拒的必须如实报出 findingKey');
    const leaked = db.prepare('SELECT COUNT(*) AS n FROM attention_acks WHERE finding_key = ?').get(`rec:${otherIds[0]}`).n;
    assert.strictEqual(leaked, 0, '无权限的发现绝不能被批量确认写入 ack 行');
  });

  check('已归档任务的发现不会被批量确认误伤', () => {
    const archivedIds = recIdsOf(db, 9003);
    const n = db.prepare('SELECT COUNT(*) AS n FROM attention_acks WHERE finding_key = ?').get(`rec:${archivedIds[0]}`).n;
    assert.strictEqual(n, 0, '归档任务的发现本就不在聚合范围内，不应被批量写 ack');
  });

  // ── 按任务收窄 ──────────────────────────────────────────────────────────
  check('按任务批量确认只影响该任务', () => {
    db.prepare('DELETE FROM attention_acks').run();
    db.prepare(`INSERT INTO recommendations
        (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
         action_target_type, action_target_code, action_target_name, action_direction,
         expert_decision_status, physics_check_passed, created_at)
        VALUES (9002, 'TC64-REC-EXTRA', 'process', 'yield', '他人任务的第二条',
                'metric', 'TC64_M', 'TC64 测点', 'increase', 'pending', 1, datetime('now'))`).run();
    const adminActor = { id: 900, role: 'admin' };
    const res = svc.bulkAckAttention(db, adminActor, { taskId: 9001 }, assertWritable);
    assert.strictEqual(res.acked, TOTAL_FINDINGS, '按任务确认应覆盖该任务全部待办');
    assert.strictEqual(res.denied, 0, '该任务全部有权，不应有被拒');
    const otherAcked = db.prepare(`SELECT COUNT(*) AS n FROM attention_acks a
       JOIN recommendations r ON ('rec:' || r.id) = a.finding_key WHERE r.task_id = 9002`).get().n;
    assert.strictEqual(otherAcked, 0, '按任务确认不得溢出到其它任务');
  });

  // ── 界面确实不再用当前页当范围 ──────────────────────────────────────────
  check('汇聚中心主按钮走服务端批量接口而非遍历本页缓存', () => {
    const fs = require('fs');
    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-attention-center.js'), 'utf8');
    const bulk = page.slice(page.indexOf('function _attnBulkHandleCurrent'), page.indexOf('async function _attnBulkHandlePage'));
    assert.ok(/attention\.bulkAck/.test(bulk), '主按钮必须调用 attention.bulkAck');
    assert.ok(!/_attnCache\.findings/.test(bulk), '主按钮不得再以当前页缓存作为确认范围');
    assert.ok(/attn\.bulkHandlePage/.test(page), '「仅确认本页」必须保留为次要操作');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-ATTENTION-BULK：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
