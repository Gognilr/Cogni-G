/**
 * V6.5 第六轮：R18 当前驳回证据与 R19 建议方向多样性。
 *
 * 运行方式：
 *   node test/v65-r18-r19.js --artifact-dir <旧交付目录> --mode red-r18
 *   node test/v65-r18-r19.js --artifact-dir <旧交付目录> --mode red-r19
 *   node test/v65-r18-r19.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 红态只读检查旧交付库；绿态通过真实 renderer → preload → IPC → ruleRepository
 * 读取规则中心数据，反例只写入临时副本，不触碰交付库或活动用户库。
 */
'use strict';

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
const SYNTHETIC_TASK_LIKE = 'V65_SYNTHETIC_DEMO：%';
const SNAPSHOT_DESCRIPTION_RE = /根据\s*\d+\s*条历史建议[\s\S]*驳回率\s*\d+%/;

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function loadArtifact(artifactDir) {
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const dbPath = path.join(artifactDir, 'chemical-decision.db');
  assert.ok(fs.existsSync(manifestPath), `交付 manifest 不存在：${manifestPath}`);
  assert.ok(fs.existsSync(dbPath), `交付数据库不存在：${dbPath}`);
  return { manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf8')), dbPath };
}

function openSqlite(dbPath, readonly = true) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly, fileMustExist: true });
  if (readonly) db.pragma('query_only=ON');
  return db;
}

function readDraftRows(db) {
  return db.prepare(`
    SELECT r.id, r.rule_description, r.rule_name, r.rule_code,
           s.recommendation_id, rec.action_target_code, rec.action_direction
      FROM constraint_rules r
      JOIN constraint_rule_rejection_sources s ON s.rule_id = r.id
      JOIN recommendations rec ON rec.id = s.recommendation_id
     WHERE r.source = 'auto_from_rejection' AND r.enabled = 0
     ORDER BY r.id, s.recommendation_id
  `).all();
}

function draftFacts(db) {
  const rows = readDraftRows(db);
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) {
      byId.set(row.id, {
        id: row.id,
        rule_description: row.rule_description,
        rule_name: row.rule_name,
        rule_code: row.rule_code,
        target: row.action_target_code,
        direction: row.action_direction,
        source_recommendation_count: 0,
      });
    }
    byId.get(row.id).source_recommendation_count += 1;
  }
  return [...byId.values()];
}

function currentEvidence(db, target, direction) {
  const row = db.prepare(`
    SELECT COUNT(*) AS total_count,
           COALESCE(SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END), 0) AS rejected_count
      FROM recommendations
     WHERE action_target_code=? AND action_direction=?
  `).get(target, direction);
  return {
    action_target_code: target,
    action_direction: direction,
    total_count: Number(row.total_count),
    rejected_count: Number(row.rejected_count),
    rejection_rate: Number(row.total_count) > 0 ? Number(row.rejected_count) / Number(row.total_count) : 0,
  };
}

function readAggregationGroups(db) {
  return db.prepare(`
    SELECT action_target_code AS target,
           action_direction AS direction,
           COUNT(*) AS total_count,
           SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END) AS rejected_count,
           CAST(SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END) AS REAL) / COUNT(*) AS rejection_rate
      FROM recommendations
     GROUP BY action_target_code, action_direction
     ORDER BY target, direction
  `).all().map(row => ({
    ...row,
    total_count: Number(row.total_count),
    rejected_count: Number(row.rejected_count),
    rejection_rate: Number(row.rejection_rate || 0),
  }));
}

function generationAt(manifest) {
  assert.match(String(manifest.generated_at || ''), /^\d{4}-\d{2}-\d{2}T/, 'manifest 缺少 generated_at');
  return manifest.generated_at;
}

function runRedR18(artifactDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  const db = openSqlite(dbPath);
  try {
    const drafts = draftFacts(db);
    assert.strictEqual(drafts.length, 1, `R18 旧交付库应只有 1 条驳回草稿，实际 ${drafts.length}`);
    const draft = drafts[0];
    const match = String(draft.rule_description || '').match(/根据\s*(\d+)\s*条历史建议[\s\S]*驳回率\s*(\d+)%/);
    assert.ok(match, `R18 红态缺少修复前的统计快照描述：${draft.rule_description}`);
    const current = currentEvidence(db, draft.target, draft.direction);
    assert.ok(Number(match[1]) !== current.total_count || Number(match[2]) !== Math.round(current.rejection_rate * 100),
      `R18 修复前快照竟与当前统计相同，红态前提失效：${JSON.stringify({ snapshot: match.slice(1), current })}`);
    const receipt = {
      gate: 'TC65-DRAFT-EVIDENCE-FRESH',
      result: 'RED',
      generated_at: generationAt(manifest),
      draft_id: draft.id,
      description_snapshot: { total_count: Number(match[1]), rejection_rate_percent: Number(match[2]) },
      current_evidence: current,
      source: 'readonly-delivery-sql',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

function runRedR19(artifactDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  const db = openSqlite(dbPath);
  try {
    const groups = readAggregationGroups(db);
    const directions = [...new Set(groups.map(group => group.direction))];
    const decreaseCount = groups.filter(group => group.direction === 'decrease')
      .reduce((sum, group) => sum + group.total_count, 0);
    assert.strictEqual(directions.length, 1, `R19 修复前应只有 1 个方向，实际 ${directions.length}`);
    assert.strictEqual(decreaseCount, 0, `R19 修复前 decrease 应为 0，实际 ${decreaseCount}`);
    const receipt = {
      gate: 'TC65-DIRECTION-DIVERSITY',
      result: 'RED',
      generated_at: generationAt(manifest),
      distinct_direction_count: directions.length,
      directions,
      decrease_recommendation_count: decreaseCount,
      groups,
      source: 'readonly-delivery-sql',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

function copyDeliveryToTemp(artifactDir, prefix) {
  const sourceDb = path.join(artifactDir, 'chemical-decision.db');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.copyFileSync(sourceDb, path.join(workDir, 'chemical-decision.db'));
  const sourceMl = path.join(artifactDir, 'ml');
  if (fs.existsSync(sourceMl)) fs.cpSync(sourceMl, path.join(workDir, 'ml'), { recursive: true });
  return workDir;
}

async function waitForLoginForm(win) {
  await win.waitForFunction(() => {
    const overlay = document.getElementById('authOverlay');
    const form = document.getElementById('authLoginForm');
    // firstWindow() 可能早于 DOMContentLoaded 返回；若此时直接提交，page-settings.js
    // 的异步 initAuth() 会在登录成功后才把 authOverlay 再设回 flex，形成假登录/遮罩回弹。
    // 等待真实初始化留下的 inline 状态，避免把启动竞态误判成 R18 规则证据失败。
    return document.readyState === 'complete'
      && overlay && form
      && overlay.style.display === 'flex'
      && form.style.display === 'block'
      && getComputedStyle(overlay).display !== 'none';
  }, undefined, { timeout: 60000 });
}

async function login(win) {
  await waitForLoginForm(win);
  await win.fill('#authUsername', SEED_USERNAME);
  await win.fill('#authPassword', SEED_PASSWORD);
  await win.click('#authSubmitBtn');
  try {
    await win.waitForFunction(() => {
      const overlay = document.getElementById('authOverlay');
      return overlay && getComputedStyle(overlay).display === 'none';
    }, undefined, { timeout: 60000 });
  } catch (error) {
    const state = await win.evaluate(() => {
      const read = id => {
        const el = document.getElementById(id);
        return el ? { display: getComputedStyle(el).display, text: String(el.textContent || '').trim().slice(0, 500) } : null;
      };
      return {
        authOverlay: read('authOverlay'),
        authError: read('authError'),
        startupOverlay: read('startupOverlay'),
        username: String(document.getElementById('authUsername')?.value || ''),
        passwordLength: String(document.getElementById('authPassword')?.value || '').length,
      };
    });
    throw new Error(`${error.message}; login_state=${JSON.stringify(state)}`);
  }
  await win.waitForFunction(() => {
    const overlay = document.getElementById('startupOverlay');
    return !overlay || getComputedStyle(overlay).display === 'none';
  }, undefined, { timeout: 60000 });
}

async function launchWorkDir(workDir) {
  const browser = await _electron.launch({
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
  return { browser, win: await browser.firstWindow() };
}

async function readRuleIpc(win) {
  return win.evaluate(async () => ({
    rules: await window.api.rule.listConstraintRules(),
  }));
}

function findDraftRule(rules) {
  return rules.find(rule => rule.source === 'auto_from_rejection' && !rule.enabled && rule.rejection_evidence);
}

function assertEvidenceMatchesDatabase(db, rule) {
  assert.ok(rule && rule.rejection_evidence, `IPC 返回的草稿缺少当前驳回证据：${JSON.stringify(rule)}`);
  const evidence = rule.rejection_evidence;
  const expected = currentEvidence(db, evidence.action_target_code, evidence.action_direction);
  assert.strictEqual(Number(evidence.total_count), expected.total_count,
    `R18 IPC 总建议数不是当前聚合：${JSON.stringify({ evidence, expected })}`);
  assert.strictEqual(Number(evidence.rejected_count), expected.rejected_count,
    `R18 IPC 驳回数不是当前聚合：${JSON.stringify({ evidence, expected })}`);
  assert.ok(Math.abs(Number(evidence.rejection_rate) - expected.rejection_rate) < 1e-9,
    `R18 IPC 驳回率不是当前聚合：${JSON.stringify({ evidence, expected })}`);
  return expected;
}

function mutateCurrentCorpus(workDir, target, direction) {
  const dbPath = path.join(workDir, 'chemical-decision.db');
  const db = openSqlite(dbPath, false);
  try {
    const accepted = db.prepare(`
      SELECT * FROM recommendations
       WHERE action_target_code=? AND action_direction=? AND expert_decision_status='accepted'
       ORDER BY id LIMIT 1
    `).get(target, direction);
    assert.ok(accepted, `R18 反例找不到可复制的 accepted 建议：${target}/${direction}`);
    const now = new Date().toISOString();
    // 反例必须是「语料增长」：把 accepted 原地改成 rejected 只能让 rejected_count +1，
    // total_count 不会变化，无法证明读取端没有冻结快照。复制一条同组建议为新行，
    // 再由真实 renderer → preload → IPC 读取这条新增驳回。
    const columns = db.prepare('PRAGMA table_info(recommendations)').all()
      .map(column => String(column.name))
      .filter(column => column !== 'id');
    assert.ok(columns.length > 0, 'R18 反例无法读取 recommendations 列定义');
    const quoteIdentifier = column => `"${column.replace(/"/g, '""')}"`;
    const values = columns.map(column => {
      if (column === 'recommendation_code') return `${accepted.recommendation_code}-R18-${Date.now()}`;
      if (column === 'expert_decision_status') return 'rejected';
      if (column === 'rejection_tags_json') return JSON.stringify(['R18-CURRENT-CORPUS-COUNTEREXAMPLE']);
      if (column === 'expert_feedback_note') return 'R18 当前语料增长反例';
      if (column === 'final_execution_value') return null;
      if (column === 'created_at' || column === 'updated_at') return now;
      return accepted[column];
    });
    const inserted = db.prepare(`
      INSERT INTO recommendations (${columns.map(quoteIdentifier).join(',')})
      VALUES (${columns.map(() => '?').join(',')})
    `).run(...values);
    assert.strictEqual(inserted.changes, 1, `R18 反例没有新增建议 ${target}/${direction}`);
    return { recommendation_id: Number(inserted.lastInsertRowid), source_recommendation_id: accepted.id, added_at: now };
  } finally {
    db.close();
  }
}

async function assertRulesCenterEvidence(win, rule, evidence) {
  await win.evaluate(() => switchPage('page-rules-center'));
  await win.waitForFunction(() => {
    const el = document.querySelector('#page-rules-center .data-table');
    return !!el && el.innerText.includes('当前驳回证据');
  }, undefined, { timeout: 60000 });
  const listText = await win.locator('#page-rules-center').innerText();
  assert.ok(listText.includes(`${evidence.rejected_count}/${evidence.total_count}`),
    `规则中心列表未显示当前聚合数字：${listText.slice(-2000)}`);
  const detailButton = win.locator('[data-action="rules.viewDetail"]').first();
  assert.ok(await detailButton.count() > 0, '规则中心草稿缺少详情入口');
  const authState = await win.evaluate(() => {
    const overlay = document.getElementById('authOverlay');
    const error = document.getElementById('authError');
    return {
      display: overlay ? getComputedStyle(overlay).display : null,
      inlineDisplay: overlay ? overlay.style.display : null,
      pointerEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
      errorDisplay: error ? getComputedStyle(error).display : null,
      errorText: error ? String(error.textContent || '').trim().slice(0, 500) : null,
    };
  });
  assert.strictEqual(authState.display, 'none', `规则中心详情操作前登录遮罩重新出现：${JSON.stringify(authState)}`);
  await detailButton.click();
  await win.waitForFunction(() => document.body.innerText.includes('当前驳回证据'), undefined, { timeout: 60000 });
  const detailText = await win.locator('body').innerText();
  assert.ok(detailText.includes(`${evidence.rejected_count}/${evidence.total_count}`),
    `规则中心详情未显示当前聚合数字：${detailText.slice(-2500)}`);
  return { list_contains_current_evidence: true, detail_contains_current_evidence: true };
}

async function runGreen(artifactDir, evidenceDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  fs.mkdirSync(evidenceDir, { recursive: true });
  const primaryWorkDir = copyDeliveryToTemp(artifactDir, 'cognig-v65-r18-r19-');
  let primaryBrowser;
  let counterWorkDir;
  let counterBrowser;
  try {
    const primary = await launchWorkDir(primaryWorkDir);
    primaryBrowser = primary.browser;
    await primary.win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await login(primary.win);
    const primaryIpc = await readRuleIpc(primary.win);
    assert.ok(Array.isArray(primaryIpc.rules), `R18/R19 list IPC 不是数组：${JSON.stringify(primaryIpc)}`);
    const primaryDb = openSqlite(path.join(primaryWorkDir, 'chemical-decision.db'));
    let firstEvidence;
    let uiEvidence;
    let directionReceipt;
    try {
      const drafts = primaryIpc.rules.filter(rule => rule.source === 'auto_from_rejection' && !rule.enabled);
      assert.ok(drafts.length > 0, 'R18/R19 绿态必须有自动驳回草稿');
      assert.ok(drafts.every(rule => !SNAPSHOT_DESCRIPTION_RE.test(String(rule.rule_description || ''))),
        `R18 新草稿描述仍冻结了总数/驳回率：${JSON.stringify(drafts)}`);
      firstEvidence = assertEvidenceMatchesDatabase(primaryDb, findDraftRule(primaryIpc.rules));
      uiEvidence = await assertRulesCenterEvidence(primary.win, findDraftRule(primaryIpc.rules), firstEvidence);

      const groups = readAggregationGroups(primaryDb);
      const aggregateGroups = groups.filter(group => group.total_count >= 3 && group.rejection_rate >= 0.6);
      const aggregateDirections = [...new Set(aggregateGroups.map(group => group.direction))];
      assert.ok(aggregateDirections.length >= 2,
        `R19 绿态要求两个方向各有完整驳回聚合组：${JSON.stringify({ groups, aggregateGroups })}`);
      for (const direction of aggregateDirections) {
        assert.ok(aggregateGroups.some(group => group.direction === direction),
          `R19 方向 ${direction} 缺少完整聚合组`);
      }
      directionReceipt = {
        distinct_direction_count: new Set(groups.map(group => group.direction)).size,
        directions: [...new Set(groups.map(group => group.direction))],
        aggregate_groups: aggregateGroups,
      };
    } finally {
      primaryDb.close();
    }

    const firstDraft = findDraftRule(primaryIpc.rules);
    assert.ok(firstDraft && firstDraft.rejection_evidence, 'R18 反例缺少可用的草稿证据');
    counterWorkDir = copyDeliveryToTemp(artifactDir, 'cognig-v65-r18-r19-counter-');
    const mutation = mutateCurrentCorpus(counterWorkDir,
      firstDraft.rejection_evidence.action_target_code,
      firstDraft.rejection_evidence.action_direction);
    const counter = await launchWorkDir(counterWorkDir);
    counterBrowser = counter.browser;
    await counter.win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await login(counter.win);
    const counterIpc = await readRuleIpc(counter.win);
    const counterDraft = findDraftRule(counterIpc.rules);
    const counterDb = openSqlite(path.join(counterWorkDir, 'chemical-decision.db'));
    let counterEvidence;
    try {
      counterEvidence = assertEvidenceMatchesDatabase(counterDb, counterDraft);
      assert.strictEqual(counterEvidence.total_count, firstEvidence.total_count + 1,
        `R18 语料增长反例未让总数实时变化：${JSON.stringify({ before: firstEvidence, after: counterEvidence })}`);
      assert.strictEqual(counterEvidence.rejected_count, firstEvidence.rejected_count + 1,
        `R18 语料增长反例未让驳回数实时变化：${JSON.stringify({ before: firstEvidence, after: counterEvidence })}`);
      assert.ok(!SNAPSHOT_DESCRIPTION_RE.test(String(counterDraft.rule_description || '')),
        `R18 反例库描述重新出现冻结数字：${counterDraft.rule_description}`);
    } finally {
      counterDb.close();
    }

    const receipt = {
      gate: 'TC65-R18-R19',
      result: 'GREEN',
      generated_at: generationAt(manifest),
      r18: {
        route: 'a-live-rendered-evidence',
        draft_id: firstDraft.id,
        description: firstDraft.rule_description,
        current_evidence: firstEvidence,
        ui: uiEvidence,
        counterexample: {
          mutated_recommendation_id: mutation.recommendation_id,
          current_evidence_after_growth: counterEvidence,
        },
      },
      r19: directionReceipt,
      source: 'renderer-preload-rule-ipc-plus-readonly-sql-counterexample',
    };
    fs.writeFileSync(path.join(evidenceDir, 'v65-r18-r19.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(receipt));
  } finally {
    if (primaryBrowser) await primaryBrowser.close();
    if (counterBrowser) await counterBrowser.close();
    if (fs.existsSync(primaryWorkDir)) fs.rmSync(primaryWorkDir, { recursive: true, force: true });
    if (counterWorkDir && fs.existsSync(counterWorkDir)) fs.rmSync(counterWorkDir, { recursive: true, force: true });
  }
}

async function main() {
  const artifactDir = requiredPath('--artifact-dir');
  const mode = arg('--mode') || 'green';
  const evidenceDir = arg('--evidence-dir')
    ? path.resolve(arg('--evidence-dir'))
    : path.join(artifactDir, 'r18-r19-evidence');
  if (mode === 'red-r18') return runRedR18(artifactDir);
  if (mode === 'red-r19') return runRedR19(artifactDir);
  if (mode === 'green') return runGreen(artifactDir, evidenceDir);
  throw new Error(`未知模式：${mode}`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
