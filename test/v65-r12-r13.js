/**
 * V6.5 第四轮真实产品入口门：R12 / R13。
 *
 * 运行方式（外部交付目录必填，故不挂 npm script）：
 *   node test/v65-r12-r13.js --artifact-dir <旧交付目录> --mode red-r12
 *   node test/v65-r12-r13.js --artifact-dir <旧交付目录> --mode red-r13
 *   node test/v65-r12-r13.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 测试只复制交付库到临时 userData；故障注入也只作用于临时副本，不改交付目录和用户活动库。
 * R12 通过 renderer → preload → dashboard:sceneSummary 取数；R13 的草稿计数通过
 * renderer → preload → rule:countDraftRules 取数，来源行与故障删除在隔离副本中复核。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const electronModule = require('electron');
const ELECTRON_BINARY = typeof electronModule === 'string'
  ? electronModule
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SEED_USERNAME = 'v65_seed_admin';
const SEED_PASSWORD = 'V65SeedAdmin@2026!';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function openSqlite(dbPath) {
  const Database = require('better-sqlite3');
  return new Database(dbPath);
}

function copyDeliveryToTemp(artifactDir) {
  const sourceDb = path.join(artifactDir, 'chemical-decision.db');
  if (!fs.existsSync(sourceDb)) throw new Error(`交付库不存在：${sourceDb}`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r12-r13-'));
  fs.copyFileSync(sourceDb, path.join(workDir, 'chemical-decision.db'));
  const sourceMl = path.join(artifactDir, 'ml');
  if (fs.existsSync(sourceMl)) fs.cpSync(sourceMl, path.join(workDir, 'ml'), { recursive: true });
  return workDir;
}

async function waitForLoginForm(win) {
  await win.waitForFunction(() => {
    const overlay = document.getElementById('authOverlay');
    const form = document.getElementById('authLoginForm');
    return overlay && form
      && getComputedStyle(overlay).display !== 'none'
      && getComputedStyle(form).display !== 'none';
  }, undefined, { timeout: 60000 });
}

async function login(win) {
  await waitForLoginForm(win);
  await win.fill('#authUsername', SEED_USERNAME);
  await win.fill('#authPassword', SEED_PASSWORD);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const overlay = document.getElementById('authOverlay');
    return overlay && getComputedStyle(overlay).display === 'none';
  }, undefined, { timeout: 60000 });
  await win.waitForFunction(() => {
    const overlay = document.getElementById('startupOverlay');
    return !overlay || getComputedStyle(overlay).display === 'none';
  }, undefined, { timeout: 60000 });
}

function unwrap(response, label) {
  assert.ok(response && response.ok, `${label} IPC 失败：${JSON.stringify(response)}`);
  return response.data;
}

async function launchWithArtifact(artifactDir) {
  const workDir = copyDeliveryToTemp(artifactDir);
  const app = await _electron.launch({
    executablePath: ELECTRON_BINARY,
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${workDir}`, '.'],
    cwd: ROOT,
    env: {
      ...process.env,
      GZT_SMOKE: '1',
      GZT_SMOKE_USERDATA: workDir,
      ML_MODEL_DIR: path.join(workDir, 'ml', 'models'),
    },
  });
  return { app, workDir, dbPath: path.join(workDir, 'chemical-decision.db') };
}

async function readSceneSummary(win) {
  return unwrap(await win.evaluate(() => window.api.dashboard.sceneSummary()), 'dashboard:sceneSummary');
}

async function readDraftCount(win) {
  return Number(unwrap(await win.evaluate(() => window.api.rule.countDraftRules()), 'rule:countDraftRules').count);
}

async function readDraftPayload(win) {
  return unwrap(await win.evaluate(() => window.api.rule.countDraftRules()), 'rule:countDraftRules');
}

/**
 * R14-①：`decision_at` 必须在 IPC 边界被剥离。
 *
 * 这条走**真实渲染层调用** `window.api.recommendation.decide(...)`，带上一个 2000 年的
 * decision_at。它写的是 `recommendations.updated_at`——专家决策发生的时刻。断言不是
 * "调用报错"（剥离是静默的），而是**库里的时间戳没有被改成 2000 年**：只断报错的话，
 * 把剥离改成透传、让它成功写入，这条照样绿。
 */
async function assertDecisionAtStripped(win, dbPath) {
  const db = openSqlite(dbPath);
  let target;
  try {
    target = db.prepare(`SELECT id, task_id, expert_decision_status, updated_at FROM recommendations
      WHERE expert_decision_status='pending' ORDER BY id LIMIT 1`).get()
      || db.prepare(`SELECT id, task_id, expert_decision_status, updated_at FROM recommendations
      WHERE expert_decision_status='rejected' ORDER BY id DESC LIMIT 1`).get();
  } finally {
    db.close();
  }
  assert.ok(target, 'R14 找不到可用于 decision_at 反例的建议');
  const FORGED = '2000-01-01T00:00:00.000Z';
  const before = String(target.updated_at || '');
  // ⚠ 必须带上目标当前状态：`decide()` 的 expected_decision_status 默认是 'pending'，
  // 交付库里已经没有 pending 建议，不传就会被并发校验挡在写库之前——那样这条断言
  // 就变成恒真的（调用压根没走到 decision_at，剥不剥离都"没被改成 2000 年"）。
  const outcome = await win.evaluate(async ({ id, forged, expected }) => {
    try {
      const res = await window.api.recommendation.decide({
        recommendation_id: id,
        expected_decision_status: expected,
        expert_decision_status: 'rejected',
        expert_feedback_note: `R14 decision_at 伪造反例 ${Date.now()}`,
        rejection_tags_json: JSON.stringify([{ category: 'synthetic_demo', label: 'R14' }]),
        decision_at: forged,
      });
      return { ok: !!(res && res.ok !== false), res: JSON.stringify(res).slice(0, 300) };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error).slice(0, 300) };
    }
  }, { id: target.id, forged: FORGED, expected: String(target.expert_decision_status || 'pending') });

  const after = openSqlite(dbPath);
  let updatedAt;
  try {
    updatedAt = String((after.prepare('SELECT updated_at FROM recommendations WHERE id=?').get(target.id) || {}).updated_at || '');
  } finally {
    after.close();
  }
  // 三条缺一不可：调用必须真的成功、时间戳必须真的被改写过、且改成的不是伪造值。
  // 只断"不是 2000 年"的话，调用失败或没写库时这条同样绿——那就白写了。
  assert.ok(outcome.ok, `R14 反例前提不成立：decide 调用未成功，断言将失去意义：${JSON.stringify(outcome)}`);
  assert.notStrictEqual(updatedAt, before,
    `R14 反例前提不成立：decide 成功了却没有改写 updated_at（${updatedAt}），无法判断 decision_at 是否被采信`);
  assert.notStrictEqual(updatedAt, FORGED,
    `R14 渲染层伪造的 decision_at 被写进了 recommendations.updated_at：${updatedAt}`);
  assert.ok(!updatedAt.startsWith('2000-'),
    `R14 决策时间戳被改到了 2000 年：${updatedAt}`);
  return {
    recommendation_id: target.id, forged: FORGED,
    updated_at_before: before, stored_updated_at: updatedAt, call: outcome,
  };
}

async function runRedR12(artifactDir) {
  const { app, workDir } = await launchWithArtifact(artifactDir);
  try {
    const win = await app.firstWindow();
    await win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await login(win);
    const summary = await readSceneSummary(win);
    assert.strictEqual(summary.economics.missing_price_count, 6,
      `R12 修复前应看到 6 个缺价项：${JSON.stringify(summary.economics)}`);
    assert.strictEqual(summary.economics.missing_binding_count, 0,
      `R12 红态不应把缺绑定混入缺价根因：${JSON.stringify(summary.economics)}`);
    const receipt = {
      gate: 'TC65-ECON-PRICE-COVER', result: 'RED',
      missing_price_count: summary.economics.missing_price_count,
      missing_binding_count: summary.economics.missing_binding_count,
      active_book: summary.economics.active_book,
      source: 'renderer-preload-dashboard-ipc',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    await app.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runRedR13(artifactDir) {
  const { app, workDir } = await launchWithArtifact(artifactDir);
  try {
    const win = await app.firstWindow();
    await win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await login(win);
    const count = await readDraftCount(win);
    assert.strictEqual(count, 0, `R13 修复前应复现草稿计数为 0，实际为 ${count}`);
    const db = openSqlite(path.join(workDir, 'chemical-decision.db'));
    try {
      const rejected = db.prepare("SELECT COUNT(*) AS n FROM recommendations WHERE expert_decision_status='rejected'").get().n;
      assert.ok(rejected >= 3, `R13 红态交付库没有足够的来源驳回记录：${rejected}`);
      const manualRules = db.prepare("SELECT COUNT(*) AS n FROM constraint_rules WHERE source='manual'").get().n;
      assert.ok(manualRules >= 1, `R13 红态交付库规则基线异常：${manualRules}`);
      console.log(JSON.stringify({
        gate: 'TC65-REJECTION-SEDIMENT', result: 'RED',
        draft_rule_count: count, rejected_recommendation_count: rejected,
        manual_rule_count: manualRules, source: 'renderer-preload-rule-ipc',
      }));
    } finally {
      db.close();
    }
  } finally {
    await app.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}


async function runGreen(artifactDir, evidenceDir) {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const { app, workDir, dbPath } = await launchWithArtifact(artifactDir);
  const receipt = { gate: 'TC65-R12-R13', result: 'GREEN' };
  try {
    const win = await app.firstWindow();
    await win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await login(win);

    const summary = await readSceneSummary(win);
    assert.strictEqual(summary.economics.missing_price_count, 0,
      `R12 绿态 active book 仍缺价：${JSON.stringify(summary.economics)}`);
    assert.strictEqual(summary.economics.missing_binding_count, 0,
      `R12 绿态仍缺绑定：${JSON.stringify(summary.economics)}`);

    const db = openSqlite(dbPath);
    try {
      const activeBook = db.prepare('SELECT id FROM econ_price_books WHERE is_active=1 ORDER BY id DESC LIMIT 1').get();
      assert.ok(activeBook, 'R12 绿态缺少 active book');
      const victim = db.prepare('SELECT item_code FROM econ_prices WHERE book_id=? ORDER BY item_code LIMIT 1').get(activeBook.id);
      assert.ok(victim, 'R12 绿态 active book 没有可做反例的价格项');
      const removed = db.prepare('DELETE FROM econ_prices WHERE book_id=? AND item_code=?').run(activeBook.id, victim.item_code);
      assert.ok(removed.changes > 0, `R12 删除 active-book 价格反例未删除任何行：${victim.item_code}`);
      const redAfterDelete = await readSceneSummary(win);
      assert.strictEqual(redAfterDelete.economics.missing_price_count, 1,
        `R12 删除一个 active-book 价格项后必须重新变红：${JSON.stringify(redAfterDelete.economics)}`);
      receipt.r12 = {
        green: summary.economics,
        deleted_active_book_item: victim.item_code,
        deleted_price_rows: removed.changes,
        red_after_delete: redAfterDelete.economics,
      };

      // 恢复 R12 临时反例，避免影响同一临时副本后续的 R13 取证。
      const firstPrice = db.prepare(`SELECT unit_price,unit,effective_at,pack_id,data_origin
        FROM econ_prices WHERE book_id=? ORDER BY item_code LIMIT 1`).get(activeBook.id);
      assert.ok(firstPrice, 'R12 临时反例恢复缺少价格基准');
      db.prepare(`INSERT INTO econ_prices
        (book_id,item_code,unit_price,unit,effective_at,pack_id,data_origin)
        VALUES (?,?,?,?,?,?,?)`).run(activeBook.id, victim.item_code, firstPrice.unit_price,
        firstPrice.unit, firstPrice.effective_at, firstPrice.pack_id, firstPrice.data_origin);
    } finally {
      db.close();
    }

    // R14-①：先验 decision_at 不可由渲染层伪造（会驳回一条建议，故放在草稿取证之前，
    // 且用真实 renderer 调用；下面的草稿断言不依赖这条被改动的建议）。
    receipt.r14_decision_at = await assertDecisionAtStripped(win, dbPath);

    const draftPayload = await readDraftPayload(win);
    const draftCount = Number(draftPayload.count);
    assert.ok(draftCount > 0, `R13 绿态必须有待确认草稿，实际为 ${draftCount}`);
    assert.ok(Array.isArray(draftPayload.live_draft_rule_ids)
      && draftPayload.live_draft_rule_ids.length === draftCount,
      `R14 驾驶舱与规则中心必须共用同一判据（count 与 live_draft_rule_ids 不一致）：${JSON.stringify(draftPayload)}`);

    const verifyDb = openSqlite(dbPath);
    try {
      const drafts = verifyDb.prepare(`SELECT id,rule_description,source,enabled
        FROM constraint_rules WHERE source='auto_from_rejection' AND enabled=0 ORDER BY id`).all();
      assert.strictEqual(drafts.length, draftCount, 'R13 IPC 计数与实际草稿行不一致');

      // R14-②：血缘必须在关联表里，且**不得**再出现在用户可编辑的描述中。
      const provenance = drafts.map(draft => {
        assert.ok(!/\[source_(recommendations|tasks):/.test(String(draft.rule_description || '')),
          `R14 草稿 ${draft.id} 的来源仍写在可编辑描述里：${draft.rule_description}`);
        const links = verifyDb.prepare(`SELECT s.recommendation_id, s.task_id, rec.expert_decision_status
            FROM constraint_rule_rejection_sources s
            JOIN recommendations rec ON rec.id = s.recommendation_id
           WHERE s.rule_id = ? ORDER BY s.recommendation_id`).all(draft.id);
        assert.ok(links.length > 0, `R14 草稿 ${draft.id} 在关联表里没有任何来源行`);
        assert.ok(links.every(row => row.expert_decision_status === 'rejected'),
          `R14 草稿 ${draft.id} 的来源并非全部驳回：${JSON.stringify(links)}`);
        assert.ok(links.every(row => !!verifyDb.prepare('SELECT 1 FROM analysis_tasks WHERE id=?').get(row.task_id)),
          `R14 草稿 ${draft.id} 的来源任务已不存在：${JSON.stringify(links)}`);
        return { id: draft.id, recommendationIds: links.map(row => row.recommendation_id), taskIds: [...new Set(links.map(row => row.task_id))] };
      });
      receipt.r13 = { draft_count: draftCount, provenance, live_draft_rule_ids: draftPayload.live_draft_rule_ids };

      // R19 允许同一演示语料同时产出多个方向的高驳回草稿；因此这里不能
      // 只删第一条草稿的来源后就断言全局计数归零。先在第一条草稿上验证
      // `some` 语义，再把所有草稿的来源全部删掉，验证全局死草稿不计数。
      const firstSourceIds = provenance[0].recommendationIds;
      const allSourceIds = [...new Set(provenance.flatMap(item => item.recommendationIds))];
      const deletedSourceIds = new Set();
      const deleteRecs = ids => {
        const pending = ids.filter(id => !deletedSourceIds.has(id));
        if (pending.length === 0) return;
        const placeholders = pending.map(() => '?').join(',');
        verifyDb.prepare(`DELETE FROM execution_feedbacks WHERE recommendation_id IN (${placeholders})`).run(...pending);
        verifyDb.prepare(`DELETE FROM recommendations WHERE id IN (${placeholders})`).run(...pending);
        pending.forEach(id => deletedSourceIds.add(id));
      };

      // R14-③：`some` 语义——三条来源删掉一条，那个模式并没有被推翻，草稿必须还在。
      // 少了这条断言，把判据写成 `all` 也能通过下面的"全删归零"，两种语义分辨不出来。
      if (firstSourceIds.length > 1) {
        deleteRecs([firstSourceIds[0]]);
        const partial = await readDraftCount(win);
        assert.strictEqual(partial, draftCount,
          `R14 删掉 ${firstSourceIds.length} 条来源中的 1 条后草稿不应消失（判据须为 some 而非 all）：${partial}`);
        receipt.r13.partial_delete_keeps_draft = { deleted: [firstSourceIds[0]], draft_count: partial };
      }

      // 全部草稿的来源删光 → 不再有依据，必须归零。
      deleteRecs(allSourceIds);
      const countAfterSourceDelete = await readDraftCount(win);
      assert.strictEqual(countAfterSourceDelete, 0,
        `R13 删除来源驳回后草稿不得仍被计数：${countAfterSourceDelete}`);
      // 规则中心读的是同一个 live_draft_rule_ids，必须一起变空，否则两个面又会各说各话。
      const emptied = await readDraftPayload(win);
      assert.deepStrictEqual(emptied.live_draft_rule_ids, [],
        `R14 来源删光后规则中心仍会把它列成待确认：${JSON.stringify(emptied)}`);
      receipt.r13.source_delete_counterexample = {
        deleted_recommendation_ids: [...deletedSourceIds],
        draft_count_after_delete: countAfterSourceDelete,
      };
    } finally {
      verifyDb.close();
    }

    fs.writeFileSync(path.join(evidenceDir, 'v65-r12-r13.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(receipt));
  } finally {
    await app.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const artifactDir = requiredPath('--artifact-dir');
  const mode = arg('--mode') || 'green';
  const evidenceDir = arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : path.join(artifactDir, 'r12-r13-evidence');
  if (mode === 'red-r12') return runRedR12(artifactDir);
  if (mode === 'red-r13') return runRedR13(artifactDir);
  if (mode === 'green') return runGreen(artifactDir, evidenceDir);
  throw new Error(`未知模式：${mode}`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
