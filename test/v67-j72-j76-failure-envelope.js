'use strict';
/**
 * TC67-J72-J76-FAILURE-ENVELOPE
 * —— 失败信封的唯一读取器 + 原因码人话表 + 级联删除计划的 schema 派生完备性。
 *
 * ## 这道门守什么（族 2「错误消息不是人话」四条的共同能力）
 *
 * 共同根因是**诊断信息明明存在，却在某一层被丢掉或不翻译**：
 *
 * | 编号 | 现象 | 丢在哪一层 |
 * |---|---|---|
 * | J72 | toast 是「恢复失败：」后面**空白** | 信封形状：前置闸返回 `ipcErr` 的 `{ok:false,errorMsg}`，渲染层只读 `.success`/`.error` |
 * | J74 | 「恢复失败：恢复失败: …」 | 服务层自带措辞前缀，渲染层又拼一次 |
 * | J75 | `EPERM: operation not permitted, rename …` 原文上屏 | 没有人话层，也没重试 |
 * | J76 | `Error invoking remote method '…': SqliteError: FOREIGN KEY constraint failed` | 异常直接跨过 IPC 边界；且级联清单漂移 |
 *
 * ## 判据纪律（这三条是本门的要害）
 *
 * 1. **主判据落在用户可见的那一层**——真 `BrowserWindow` 加载真 `index.html`，
 *    驱动**真的** `window.restoreBackup` / `window._doDeleteWithCascade`，读**真的**
 *    `#toast-container` DOM。IPC 返回体证明不了界面活着。
 *    这里只桩掉 IPC 边界与确认弹层（它们是输入条件，不是被测对象）。
 *
 * 2. **⚠ 最容易写成恒真的地方**：断言「toast 非空」在 J72 修复前**也是绿的**——
 *    `t('恢复失败：')` 是常量前缀，恒非空，`result.error || ''` 只是把右侧降级成空串。
 *    所以判据的主语是**冒号右侧**，而且必须命中真因关键词。
 *    每条断言都配了「该事确实能发生」的**同产物对照**（A2 / A5 / C6）。
 *
 * 3. **守形态不守字符串**：机器原文的识别按形态（异常类名前缀 / errno 前缀 / 裸大写码 / 栈帧），
 *    不硬编码 `SqliteError` 或 `EPERM` 这些具体串；级联覆盖面从 `PRAGMA foreign_key_list`
 *    现算，不比对手写表名清单。
 *
 * 用法：npx electron --no-sandbox test/v67-j72-j76-failure-envelope.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

/** 机器形态：本门自己的判据，与渲染层的 _GW_MACHINE_SHAPES 同形态但独立实现（不共享实现＝不自证）。 */
const MACHINE_SHAPES = [
  /Error invoking remote method/,
  /[A-Za-z_$][\w$]*Error\s*:/,
  /\bE[A-Z]{2,}\s*:/,
  /\bSQLITE_[A-Z_]+\b/,
];
function machineHits(text) {
  return MACHINE_SHAPES.filter((re) => re.test(String(text || ''))).map((re) => String(re));
}

// ══════════════════════════════════════════════════════════════════════════════
// A 段 · 真 toast DOM（用户可见层）
// ══════════════════════════════════════════════════════════════════════════════

/** 在真渲染进程里跑一次"给定信封 → 用户看到什么"。返回 toast 的纯文本数组。 */
async function driveRenderer(win, script) {
  return win.webContents.executeJavaScript(`(async () => {
    // 每次清空 toast 宿主，避免上一条串味。
    var c = document.getElementById('toast-container');
    if (c) c.innerHTML = '';
    ${script}
    await new Promise(r => setTimeout(r, 60));
    var host = document.getElementById('toast-container');
    return host ? Array.prototype.map.call(host.querySelectorAll('.gw-toast'), function(el){ return el.textContent || ''; }) : [];
  })()`);
}

/** 恢复路径的公共桩：确认框直接放行、授权令牌直接给、进度条与历史列表置空操作。 */
const RESTORE_STUBS = `
  window.showConfirmModal = function (msg, cb) { return cb(); };
  window.requestCapabilityToken = async function () { return 'TEST-CAP'; };
  window.showProgress = function () {}; window.updateProgress = function () {}; window.hideProgress = function () {};
  window.loadBackupHistory = function () {};
  window.renderBackup = function () {};
`;

async function runRendererChecks(win) {
  // ── A1 J72 主判据：冒号右侧必须有实质内容，且命中真因 ────────────────────
  await checkAsync('A1 【J72 主判据·真 toast DOM】前置闸的 ipcErr 信封：冒号右侧有实质内容且命中真因关键词', async () => {
    const toasts = await driveRenderer(win, `
      ${RESTORE_STUBS}
      window.api = window.api || {}; window.api.backup = window.api.backup || {};
      // 这就是真机上撞到的那一个信封（system.ts 的"未设置统一备份密码"前置闸）。
      window.api.backup.restore = async function () {
        return { ok: false, errorCode: 'BACKUP_PASSWORD_NOT_SET', messageCode: 'BACKUP_PASSWORD_NOT_SET',
                 errorMsg: '未设置统一备份密码，请先设置备份密码或手动输入该备份的密码', timestamp: new Date().toISOString() };
      };
      await window.restoreBackup();
    `);
    assert.strictEqual(toasts.length, 1, `应当恰好弹出 1 条 toast，实得 ${toasts.length} 条：${JSON.stringify(toasts)}`);
    const text = toasts[0];
    const idx = text.indexOf('：');
    assert.ok(idx >= 0, `toast 里找不到冒号，无法定位原因段：${text}`);
    const tail = text.slice(idx + 1).replace(/[×✕]\s*$/, '').trim();
    // ⚠ 这一条就是 J72 的主判据。断言"toast 非空"在修复前也是绿的（前缀是常量），
    //   所以主语必须是冒号右侧。
    assert.ok(tail.length > 0, `冒号右侧为空 —— 这正是 J72：真因在传输层被销毁。整条 toast = ${JSON.stringify(text)}`);
    assert.ok(/备份密码/.test(tail), `冒号右侧没有命中真因关键词「备份密码」：${JSON.stringify(tail)}`);
  });

  // ── A2 同产物对照：证明"冒号右侧为空"这件事确实能发生 ────────────────────
  await checkAsync('A2 【J72 对照】同一个信封用旧读法（result.error || \'\'）确实得到空原因 —— 证明 A1 不是恒真', async () => {
    const r = await win.webContents.executeJavaScript(`(function () {
      var envelope = { ok: false, errorCode: 'BACKUP_PASSWORD_NOT_SET', messageCode: 'BACKUP_PASSWORD_NOT_SET',
                       errorMsg: '未设置统一备份密码，请先设置备份密码或手动输入该备份的密码' };
      return {
        旧读法: String(window.t('恢复失败：') + (envelope.error || '')),
        新读法: String(window.t('恢复失败：') + window.gwFailure(envelope, '未知错误').text),
        旧读法判空: !!envelope.success === false && !envelope.error,
      };
    })()`);
    assert.strictEqual(r.旧读法判空, true, '对照设置不成立：这个信封上 .error 居然有值');
    assert.ok(!/密码/.test(r.旧读法), `对照失效：旧读法竟然也带出了原因（${r.旧读法}）—— 那说明 A1 守不住 J72`);
    assert.ok(/密码/.test(r.新读法), `新读法没带出原因：${r.新读法}`);
  });

  // ── A3 J74：不得出现双重前缀 ──────────────────────────────────────────────
  await checkAsync('A3 【J74】服务层原因 + 渲染层前缀，拼出来只能有一个「恢复失败」', async () => {
    const toasts = await driveRenderer(win, `
      ${RESTORE_STUBS}
      window.api = window.api || {}; window.api.backup = window.api.backup || {};
      window.api.backup.restore = async function () {
        // 服务层现在只给原因、不给措辞前缀（J74 的结构性修法）。
        return { ok: false, errorCode: 'ASSET_LOCKED', messageCode: 'ASSET_LOCKED',
                 errorMsg: '「models」正被其他程序占用，重试 3 次后仍无法替换。已整组回滚，本机数据未发生变更' };
      };
      await window.restoreBackup();
    `);
    const text = toasts[0] || '';
    const n = (text.match(/恢复失败/g) || []).length;
    assert.strictEqual(n, 1, `「恢复失败」出现 ${n} 次 —— 双重前缀（J74）。整条 = ${JSON.stringify(text)}`);
  });

  // ── A4 J75：占用类失败必须是人话 + 指路，不得出现 errno 原文 ──────────────
  await checkAsync('A4 【J75】ml/models 被占用：toast 是人话且给出下一步，不含 errno 原文', async () => {
    const toasts = await driveRenderer(win, `
      ${RESTORE_STUBS}
      window.api = window.api || {}; window.api.backup = window.api.backup || {};
      window.api.backup.restore = async function () {
        return { ok: false, errorCode: 'ASSET_LOCKED', messageCode: 'ASSET_LOCKED',
                 errorMsg: '「models」正被其他程序占用，重试 3 次后仍无法替换' };
      };
      await window.restoreBackup();
    `);
    const text = toasts[0] || '';
    assert.ok(/占用/.test(text), `没说清是"被占用"：${JSON.stringify(text)}`);
    assert.ok(/重试|关闭/.test(text), `没有给下一步（关闭占用程序后重试）：${JSON.stringify(text)}`);
    const hits = machineHits(text);
    assert.strictEqual(hits.length, 0, `toast 里混进了机器原文形态 ${hits.join(',')}：${JSON.stringify(text)}`);
  });

  // ── A5 J76 主判据 + 同产物对照 ───────────────────────────────────────────
  await checkAsync('A5 【J76 主判据】invoke 抛出的裸 SqliteError：toast 不含机器形态，且给出下一步', async () => {
    const out = await win.webContents.executeJavaScript(`(async () => {
      var c = document.getElementById('toast-container'); if (c) c.innerHTML = '';
      window.requestCapabilityToken = async function () { return 'TEST-CAP'; };
      window.renderTaskCenter = function () {}; window.renderFeedbackCenter = function () {};
      window.api = window.api || {}; window.api.task = window.api.task || {};
      // 这就是阶段 8 真机上屏的那一条原文。
      var boom = new Error("Error invoking remote method 'task:deleteWithCascade': SqliteError: FOREIGN KEY constraint failed");
      window.api.task.deleteWithCascade = async function () { throw boom; };
      await window._doDeleteWithCascade(1);
      await new Promise(r => setTimeout(r, 60));
      var host = document.getElementById('toast-container');
      return {
        toasts: host ? Array.prototype.map.call(host.querySelectorAll('.gw-toast'), function(el){ return el.textContent || ''; }) : [],
        原始message: boom.message,
      };
    })()`);
    const text = (out.toasts && out.toasts[0]) || '';
    // 对照（同一个产物、同一个异常对象）：证明"机器原文上屏"这件事确实能发生。
    const rawHits = machineHits(out.原始message);
    assert.ok(rawHits.length >= 2,
      `对照失效：异常原文本身没有机器形态（${JSON.stringify(out.原始message)}），那 A5 就是恒真的`);
    const hits = machineHits(text);
    assert.strictEqual(hits.length, 0,
      `toast 里出现机器原文形态 ${hits.join(' , ')} —— 这正是 J76。整条 = ${JSON.stringify(text)}`);
    const idx = text.indexOf('：');
    const tail = text.slice(idx + 1).replace(/[×✕]\s*$/, '').trim();
    assert.ok(tail.length > 0, `冒号右侧为空：${JSON.stringify(text)}`);
  });

  // ── A6 用户取消不是失败 ──────────────────────────────────────────────────
  await checkAsync('A6 【J72 顺带】用户取消文件对话框：不得弹出任何失败提示', async () => {
    const toasts = await driveRenderer(win, `
      ${RESTORE_STUBS}
      window.api = window.api || {}; window.api.backup = window.api.backup || {};
      window.api.backup.restore = async function () { return { ok: true, data: { canceled: true }, timestamp: '' }; };
      await window.restoreBackup();
    `);
    assert.strictEqual(toasts.length, 0, `取消操作弹出了 ${toasts.length} 条提示：${JSON.stringify(toasts)}`);
  });

  // ── A7 读取器本身：三种信封都认，且未登记码不得裸奔 ───────────────────────
  await checkAsync('A7 【收口】gwFailure 三种信封都读得出原因；未登记原因码不得独占提示', async () => {
    const r = await win.webContents.executeJavaScript(`(function () {
      return {
        新信封: window.gwFailure({ ok: false, messageCode: 'FK_CONSTRAINT_FAILED', errorMsg: '' }, '兜底').text,
        旧信封: window.gwFailure({ success: false, error: '归档库与主库不属于同一签名备份集' }, '兜底').text,
        抛出的Error: window.gwFailure(new Error("Error invoking remote method 'x:y': TypeError: boom"), '兜底').text,
        未登记码: window.gwFailure({ ok: false, messageCode: 'NEVER_REGISTERED_CODE', errorMsg: '' }, '兜底').text,
      };
    })()`);
    assert.ok(/关联数据/.test(r.新信封), `原因码没翻成人话：${r.新信封}`);
    assert.ok(/签名备份集/.test(r.旧信封), `旧式 {success,error} 信封的原因被丢掉了 —— 那正是 J72：${r.旧信封}`);
    assert.strictEqual(machineHits(r.抛出的Error).length, 0, `抛出的 Error 未剥壳：${r.抛出的Error}`);
    assert.ok(!/^NEVER_REGISTERED_CODE/.test(r.未登记码.trim()),
      `未登记的原因码整条上屏了（裸机器键）：${r.未登记码}`);
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// B 段 · 主进程分型器：只认结构化证据
// ══════════════════════════════════════════════════════════════════════════════

function runClassifierChecks() {
  const { classifyFailure, ReasonedError } = require(path.join(root, 'dist', 'main', 'ipc-failure-reason'));

  check('B1 【分型】ReasonedError 自带的原因码原样带出', () => {
    const r = classifyFailure(new ReasonedError('TASK_DELETE_BLOCKED_IMMUTABLE', '这个任务挂着准入证据快照 1 条', { n: 1 }));
    assert.strictEqual(r.reasonCode, 'TASK_DELETE_BLOCKED_IMMUTABLE');
    assert.ok(/准入证据快照/.test(r.reasonText), '原因正文丢了');
  });

  check('B2 【分型·J75】Node 的 errno 走结构化属性，判成 ASSET_LOCKED', () => {
    const e = Object.assign(new Error('EPERM: operation not permitted, rename …'), { code: 'EPERM', dest: 'D:/x/ml/models' });
    const r = classifyFailure(e);
    assert.strictEqual(r.reasonCode, 'ASSET_LOCKED', `EPERM 未被判成占用：${r.reasonCode}`);
    assert.strictEqual(machineHits(r.reasonText).length, 0, `原因正文里混进了 errno 原文：${r.reasonText}`);
  });

  check('B3 【分型·J76】better-sqlite3 的约束码走结构化属性，判成 FK_CONSTRAINT_FAILED', () => {
    const e = Object.assign(new Error('FOREIGN KEY constraint failed'), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
    assert.strictEqual(classifyFailure(e).reasonCode, 'FK_CONSTRAINT_FAILED');
  });

  check('B4 【守形态不守字符串】只有文本、没有结构化码时**不得**猜成外键失败', () => {
    // 这一条钉住"别按 message 文本分型"。按文本猜的分型换个 SQLite 版本、换个
    // 语言环境就失守，与把具体错误串硬编码进门里是同一个形态的错误。
    const e = new Error('FOREIGN KEY constraint failed');   // 没有 .code
    const r = classifyFailure(e);
    assert.notStrictEqual(r.reasonCode, 'FK_CONSTRAINT_FAILED',
      '分型器按 message 文本猜了原因码 —— 那不是结构化证据');
    assert.ok(/FOREIGN KEY/.test(r.reasonText), '分不出来时也必须把原始 message 保住（J72 的病就是丢原因）');
  });

  check('B6 【J76 结构性】高危通道的 handler 必须从统一出口返回，异常不得跨过 IPC 边界', () => {
    // 守的能力是：`invoke` 不可能 reject ⇒ 渲染层不可能 catch 到
    // `Error invoking remote method '…'` 并把它当成提示文案（那正是 J76 的上屏原文）。
    const cases = [
      { file: path.join(root, 'src', 'main', 'ipc', 'task.ts'), channel: 'task:deleteWithCascade' },
      { file: path.join(root, 'src', 'main', 'ipc', 'system.ts'), channel: 'backup:restore' },
    ];
    for (const c of cases) {
      const src = fs.readFileSync(c.file, 'utf8');
      const at = src.indexOf(`ipcMain.handle('${c.channel}'`);
      assert.ok(at > 0, `找不到 ${c.channel} 的 handler —— 判据主语不存在，等于恒真`);
      // handler 主体：到下一个 `ipcMain.handle(` 为止。
      const next = src.indexOf('ipcMain.handle(', at + 10);
      const body = src.slice(at, next > at ? next : at + 6000);
      assert.ok(/guardIpc\s*\(/.test(body),
        `${c.channel} 没有走 guardIpc —— 抛出的异常会原样跨过 IPC 边界，渲染层只能拿到 "Error invoking remote method …"`);
    }
  });

  check('B5 【J74 结构性】服务层的 restoreBackup 主体不得出现「恢复失败」这个措辞——那是展示层的词', () => {
    // ⚠ 本条第一版写成 `/error:\s*[`'"].*恢复失败/`，要求 `error:` 后**紧跟**引号；
    //   而真实写法是三元表达式 `error: state === 'ROLLED_BACK' ? \`恢复失败…\` : …`，
    //   于是**注入 J74 的原始写法之后门依然是绿的**——它在修复前也是绿的，等于没守住 J74。
    //   （反例 2 第一次实跑就是这么发现的。）
    //   改成：主体里**任何代码行**都不得出现「恢复失败」这四个字。
    //   服务层只给原因，措辞归展示层——这样双前缀在结构上不可能再出现。
    const src = fs.readFileSync(path.join(root, 'src', 'services', 'backup-service.ts'), 'utf8');
    const at = src.indexOf('async restoreBackup(');
    assert.ok(at > 0, '没定位到 restoreBackup —— 判据主语不存在，等于恒真');
    const rest = src.slice(at);
    const end = rest.indexOf('\n  /** 在数据库打开前');
    const body = end > 0 ? rest.slice(0, end) : rest;
    const lines = body.split(/\r?\n/);
    assert.ok(lines.length > 100, `只截到 ${lines.length} 行主体，范围取错了`);
    const offenders = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => { const t = l.trim(); return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')); })
      .filter(({ l }) => l.includes('恢复失败'));
    assert.strictEqual(offenders.length, 0,
      `服务层又把措辞前缀写进了返回值（渲染层还会再拼一次 ⇒ J74 双重前缀）：\n    ${offenders.map((o) => o.l.trim()).join('\n    ')}`);
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// C 段 · 级联删除计划：覆盖面从 schema 现算
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 往表里插一行"只填必填列"的夹具行。类型按 `PRAGMA table_info` 的声明给假值，
 * 调用方用 `overrides` 指定真正关心的那几列。
 */
function insertMinimalRow(db, table, overrides) {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
  const names = [];
  const values = [];
  for (const col of cols) {
    const has = Object.prototype.hasOwnProperty.call(overrides, col.name);
    if (!has && (Number(col.notnull) !== 1 || col.dflt_value != null || Number(col.pk) === 1)) continue;
    names.push(col.name);
    values.push(has ? overrides[col.name]
      : (/INT|REAL|NUM|BOOL/i.test(String(col.type)) ? 0 : `gate-${crypto.randomBytes(4).toString('hex')}`));
  }
  db.prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`)
    .run(...values);
}

/** 用产品自己的建库流程造一个空库，schema 就是真 schema，不手写 DDL。 */
function buildFreshDb(dir) {
  const dbPath = path.join(dir, 'cascade-probe.db');
  const { initDatabase, getDatabase, closeDatabase } = require(path.join(root, 'dist', 'main', 'database'));
  initDatabase(dbPath);
  const db = getDatabase();
  return { db, dbPath, close: () => { try { closeDatabase(); } catch (e) { /* 已关 */ } } };
}

function runCascadeChecks(tmpDir) {
  const policy = require(path.join(root, 'dist', 'repositories', 'task-cascade-policy'));
  const ctx = buildFreshDb(tmpDir);
  const db = ctx.db;
  try {
    check('C0 前置：候选集非空（否则下面全是恒真）', () => {
      const n = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
      assert.ok(n > 100, `库里只有 ${n} 张表，schema 没建起来`);
    });

    // 独立于被测实现，自己从 PRAGMA 现算一遍"谁引用了 analysis_tasks"。
    const refs = [];
    for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      for (const fk of db.prepare(`PRAGMA foreign_key_list("${row.name}")`).all()) {
        if (String(fk.table) === 'analysis_tasks') refs.push({ table: row.name, column: fk.from });
      }
    }
    const plan = policy.resolveTaskCascadePlan(db);

    check('C1 【守能力】每一条指向 analysis_tasks 的外键都被计划覆盖（清单漂移在结构上不可能再发生）', () => {
      assert.ok(refs.length >= 25, `只找到 ${refs.length} 条外键，判据可能退化成恒真`);
      const covered = new Set(plan.ops.map((op) => `${op.table}.${op.column}`));
      const missing = refs.filter((r) => !covered.has(`${r.table}.${r.column}`)).map((r) => `${r.table}.${r.column}`);
      assert.deepStrictEqual(missing, [],
        `这些外键没有进删除计划 —— J76 就是这么来的（当年漏了 9 张）：${missing.join('、')}`);
    });

    check('C2 【fail-closed】删除闭包里的每张表都必须有人语名', () => {
      assert.deepStrictEqual(plan.unlabeled, [],
        `这些表还没有中文名，删除时只能说出机器表名：${plan.unlabeled.join('、')}`);
    });

    check('C3 【schema 说了算，不是人分类】可空外键一律 detach、NOT NULL 一律 delete', () => {
      let checked = 0;
      for (const op of plan.ops) {
        if (op.declared) continue;                      // 无外键声明的表由显式清单决定，不在本条判据内
        const col = db.prepare(`PRAGMA table_info("${op.table}")`).all().find((c) => c.name === op.column);
        assert.ok(col, `${op.table}.${op.column} 不存在`);
        const nullable = Number(col.notnull) !== 1;
        assert.strictEqual(op.kind, nullable ? 'detach' : 'delete',
          `${op.table}.${op.column} 可空=${nullable}，却被计划成 ${op.kind}`);
        checked += 1;
      }
      assert.ok(checked >= 25, `只核了 ${checked} 条边，判据退化`);
    });

    check('C4 【证据被保住】预测台账的 task_id 可空 ⇒ 删任务只解除关联，不销毁台账行', () => {
      const op = plan.ops.find((o) => o.table === 'prediction_observations');
      assert.ok(op, '计划里没有预测台账 —— 这正是 J76 漏掉的 9 张之一');
      assert.strictEqual(op.kind, 'detach',
        '预测台账被计划成删除了。它承载 M8 的准入证据，schema 把 task_id 设成可空就是在说它能独立存在');
    });

    check('C5 【不可篡改按形态扫】库里的「禁止删除」触发器能被自动认出来', () => {
      const protectedTables = policy.listDeleteProtectedTables(db);
      assert.ok(protectedTables.size >= 5,
        `只认出 ${protectedTables.size} 张不可删表，形态扫描可能失效（实测应有 8 张）`);
      assert.ok(protectedTables.has('production_evidence_snapshots'),
        '准入证据快照的不可篡改触发器没被认出来');
    });
  } finally {
    ctx.close();
  }
}

/** C6/C7：在**同一个真库**上跑完整删除，并与"硬编码平铺清单"的老形态做对照。 */
function runCascadeBehaviourChecks(tmpDir) {
  const policy = require(path.join(root, 'dist', 'repositories', 'task-cascade-policy'));
  const ctx = buildFreshDb(path.join(tmpDir, 'behaviour'));
  const db = ctx.db;
  try {
    db.pragma('foreign_keys = ON');
    const mk = (code) => {
      db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,
        target_summary,creator_name,task_status,outbound_permission,created_at,updated_at)
        VALUES (?,?,'diagnosis','manual_input','internal','门用任务','门','draft',0,datetime('now'),datetime('now'))`).run(code, code);
      return db.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get(code).id;
    };

    check('C6 【同产物对照】给任务挂一行"老清单没有的表"，老形态确实炸 FK、新计划确实过', () => {
      const idOld = mk('AT-GATE-OLD');
      const idNew = mk('AT-GATE-NEW');
      // prediction_observations 正是 J76 漏掉的 9 张之一。
      // ⚠ 造夹具时临时关外键：这一行的其它外键（批次、模型登记、字段字典）在空库里没有
      //   对应父行，不关就插不进去。**被测行为是删除，不是插入**——删除时外键是开着的（见下）。
      const mkRow = (taskId) => {
        db.pragma('foreign_keys = OFF');
        try { insertMinimalRow(db, 'prediction_observations', { task_id: taskId }); }
        finally { db.pragma('foreign_keys = ON'); }
      };
      mkRow(idOld); mkRow(idNew);
      assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM prediction_observations WHERE task_id=?').get(idOld).c, 1,
        '夹具没造成功——下面的对照会变成恒真');

      // 老形态：只删那张硬编码清单里有的表，然后删主表。
      let oldErr = null;
      try {
        db.transaction(() => {
          for (const t of ['recommendations', 'ml_prediction_results', 'rule_check_logs', 'task_field_mappings']) {
            db.prepare(`DELETE FROM ${t} WHERE task_id = ?`).run(idOld);
          }
          db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(idOld);
        })();
      } catch (e) { oldErr = e; }
      assert.ok(oldErr, '对照失效：老形态居然删成功了 —— 那 C1 就是恒真的');
      assert.strictEqual(oldErr.code, 'SQLITE_CONSTRAINT_FOREIGNKEY',
        `对照失效：老形态报的不是外键冲突而是 ${oldErr.code}`);

      // 新计划：同一个库、同一种数据。
      const plan2 = policy.resolveTaskCascadePlan(db);
      db.transaction(() => {
        policy.executeTaskCascade(db, idNew);
        db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(idNew);
      })();
      assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM analysis_tasks WHERE id=?').get(idNew).c, 0, '新计划没删掉任务');
      assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM prediction_observations WHERE task_id IS NULL').get().c, 1,
        '预测台账行应当被保留并解除关联');
      // ⚠ 不能用整库 `foreign_key_check`：上面为造夹具关过外键，那些假父键值会把整库判脏，
      //   断言就变成了"永远红"。这里只问一件事——**还有没有行指着已删掉的那个任务**。
      const dangling = plan2.ops
        .map((op) => ({ table: op.table, n: Number(db.prepare(op.countSql).get(idNew).c) }))
        .filter((r) => r.n > 0);
      assert.deepStrictEqual(dangling, [],
        `删完之后仍有行指着已删除的任务：${dangling.map((d) => `${d.table}×${d.n}`).join('、')}`);
    });

    check('C7 【J76 阻断必须指名真因】挂着不可篡改记录时，报的是人语名 + 条数，不是触发器代号', () => {
      const id = mk('AT-GATE-IMMUTABLE');
      // ⚠ v2 快照的插入契约要求 5 条 artifact_versions 父行同时存在（`C1_SNAPSHOT_V2_CONTRACT_REQUIRED`）。
      //   这里**只临时摘掉那条 BEFORE INSERT 契约触发器**来造夹具，用完立刻装回并复验它还在。
      //   被测的 BEFORE DELETE 不可篡改触发器**全程一字未动**——摘掉被测对象就是自证。
      const insertTrigger = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_production_evidence_v2_insert_contract'",
      ).get();
      assert.ok(insertTrigger && insertTrigger.sql, '找不到 v2 插入契约触发器，夹具前提不成立');
      db.exec('DROP TRIGGER trg_production_evidence_v2_insert_contract');
      try {
        db.pragma('foreign_keys = OFF');
        insertMinimalRow(db, 'production_evidence_snapshots', { task_id: id, snapshot_contract_version: 2 });
      } finally {
        db.pragma('foreign_keys = ON');
        db.exec(insertTrigger.sql);
      }
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_production_evidence_v2_insert_contract'").get(),
        '插入契约触发器没装回去');
      assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM production_evidence_snapshots WHERE task_id=?').get(id).c, 1,
        '夹具没造成功——下面的断言会变成恒真');

      let err = null;
      try { db.transaction(() => { policy.executeTaskCascade(db, id); })(); }
      catch (e) { err = e; }
      assert.ok(err, '挂着不可篡改记录却删成功了 —— 放宽了既有校验');
      assert.strictEqual(err.reasonCode, 'TASK_DELETE_BLOCKED_IMMUTABLE',
        `原因码不对：${err.reasonCode}（报的应当是"挂着不可篡改记录"，不是 CASCADE_STEP_FAILED）`);
      assert.ok(/准入证据快照/.test(err.message), `没有指名是哪一类记录：${err.message}`);
      assert.ok(/\d+\s*条/.test(err.message), `没有给出条数（"还有 N 条挂着"才是能照着做事的话）：${err.message}`);
      assert.strictEqual(machineHits(err.message).length, 0, `阻断原因里混进了机器原文：${err.message}`);
      // 同产物对照：证明触发器代号确实会在没有这层翻译时冒出来。
      let rawErr = null;
      try { db.prepare('DELETE FROM production_evidence_snapshots WHERE task_id = ?').run(id); }
      catch (e) { rawErr = e; }
      assert.ok(rawErr && /C1_SNAPSHOT_IMMUTABLE/.test(rawErr.message),
        '对照失效：直删证据快照居然没报 C1_SNAPSHOT_IMMUTABLE，那 C7 就是恒真的');
    });
  } finally {
    ctx.close();
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// D 段 · 形态门：异常原文不得独占用户可见提示
// ══════════════════════════════════════════════════════════════════════════════

/**
 * ⚠ 这一段是**诚实记账**，不是"全修好了"。
 *
 * 收口唯一读取器之后，全仓库照出 **232 处**「把异常/错误字段原文直接拼进 showToast」
 * 的同形态写法。本轮范围是族 2 四条，不可能顺手改 232 处——
 * 所以门分两层：**本轮收口的路径硬断言 0**，**全仓库计数冻结不得增加**。
 *
 * ⚠ 基线只许降不许升。为了过门把数字调大，就是「门要守能力不守实现」里点名的那种事。
 */
/**
 * ⚠ **这个数字是 2026-09-19 首次实测定下的，不是被调大过的。**
 *
 * 我第一版按行 `grep` 猜成 226，跑起来才发现正则用 `showToast\([^)]*\)` 会被实参里的
 * `t('…')` 截断 —— 换成括号配平扫描后真实面是 **243 处**（分布见下）。
 * 记这一笔是因为「基线不许为过门而调大」是本仓库的硬纪律：
 * 从 226 改到 243 是**修正一个错误的测量**，不是为了让门变绿而放宽。
 * 往后这个数只许降、不许升。
 *
 * 2026-09-19 实测分布（前几名）：
 *   page-process-graph 39 / page-ml-monitor 37 / page-task-center 31 /
 *   page-audit-center 24 / page-task-data-editor 22 / page-rules-center 15 …
 *
 * **2026-09-20（第 4 批 B 项）：243 → 184**，三个大户收口 **59 处**到 `gwApiErr`。
 * 这是**降**，不是调宽——基线永远只许降不许升。
 * 剩下的 184 处是形态特殊、不能机械转换的那些（多参数拼接、条件分支里取不同字段等），
 * 要逐个看语义，留给后续。
 *
 * ⚠ 收口时发现**这 243 里混着不是欠账的东西**：判据正则 `\w+\.message` 会把
 * `showToast(res.message || t('已启动 Excel 训练任务'), 'success')` 这种**成功路径的业务消息**
 * 一起算进来。它不是"错误原文上屏"，机械替换反而会把成功提示改坏。
 * 本轮的转换脚本因此**一律跳过 type='success' 的调用**。
 * 这个数字当"欠账规模"的量级看没问题，当"必须改的条数"看会误导。
 */
const TOAST_RAW_BASELINE = 184;
const SEALED_PATHS = [
  { file: 'src/renderer/pages/page-backup.js', fn: 'window.restoreBackup', label: 'J72/J74/J75 恢复失败路径' },
  { file: 'src/renderer/pages/page-task-center.js', fn: 'window._doDeleteWithCascade', label: 'J76 彻底删除路径' },
];
/**
 * 形态：`showToast(...)` 的实参里出现"错误对象的字段"，且没有经过唯一读取器。
 *
 * ⚠ 不能用 `showToast\([^)]*\)` 这种正则——实参里几乎总有 `t('…')`，
 * 第一个 `)` 就把匹配截断了。实测这么写只扫到 31 处，真实面是 232 处，
 * **判据会静默退化成"基本扫不到"**。所以按括号配平扫。
 */
const RAW_FIELD_IN_ARGS = /\b\w+\.message\b|\berrorMsg\b|\b\w+\.error\b/;
/** 只量代码，不量散文：注释里引用旧写法（比如本轮那几段"原本是这样写的"）不算欠账。 */
function stripComments(text) {
  return text.split(/\r?\n/).filter((line) => {
    const t = line.trim();
    return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
  }).join('\n');
}

function scanRawToastCalls(rawSrc) {
  const src = stripComments(rawSrc);
  const hits = [];
  const re = /showToast\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    const start = i;
    for (; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') { depth -= 1; if (depth === 0) break; }
    }
    if (depth !== 0) continue;
    const call = src.slice(start, i + 1);
    if (!RAW_FIELD_IN_ARGS.test(call)) continue;
    if (/gwFailure|gwApiErr/.test(call)) continue;      // 已走唯一读取器
    hits.push(call.replace(/\s+/g, ' ').slice(0, 160));
  }
  return hits;
}

function collectRendererFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectRendererFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function runShapeChecks() {
  const files = collectRendererFiles(path.join(root, 'src', 'renderer'), []);
  const offendersByFile = new Map();
  let total = 0;
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const hits = scanRawToastCalls(src);
    if (hits.length) { offendersByFile.set(path.relative(root, file).replace(/\\/g, '/'), hits); total += hits.length; }
  }

  check('D0 前置：形态扫描确实扫到了东西（否则下面全是恒真）', () => {
    assert.ok(files.length > 30, `只扫到 ${files.length} 个渲染层文件`);
    assert.ok(total > 50, `全仓库只命中 ${total} 处，正则可能已退化成永不匹配`);
  });

  check('D1 【已收口路径硬断言 0】本轮修的两条路径不得把异常原文直接送进 toast', () => {
    for (const sealed of SEALED_PATHS) {
      const src = fs.readFileSync(path.join(root, sealed.file), 'utf8');
      const at = src.indexOf(sealed.fn);
      assert.ok(at > 0, `找不到 ${sealed.fn} —— 判据的主语不存在，等于恒真`);
      // 函数体：到下一个 `\n};` 为止，够覆盖整段。
      const end = src.indexOf('\n};', at);
      const body = src.slice(at, end > at ? end : at + 4000);
      const hits = scanRawToastCalls(body);
      assert.deepStrictEqual(hits, [],
        `${sealed.label}（${sealed.fn}）里仍有异常原文直通 toast：\n    ${hits.join('\n    ')}`);
    }
  });

  check(`D2 【欠账冻结】全仓库同形态计数不得超过基线 ${TOAST_RAW_BASELINE}`, () => {
    assert.ok(total <= TOAST_RAW_BASELINE,
      `同形态写法从 ${TOAST_RAW_BASELINE} 涨到 ${total} 处。新代码必须走 gwFailure/gwApiErr。`
      + `\n    新增分布：${[...offendersByFile].map(([f, h]) => `${f}×${h.length}`).join('、')}`);
    if (total < TOAST_RAW_BASELINE) {
      console.log(`  ℹ 欠账已降到 ${total} 处（基线 ${TOAST_RAW_BASELINE}），可以把基线调低`);
    }
  });

  check('D3 【唯一读取器不得被绕开】gwApiErr 必须是 gwFailure 的外壳，不许各自再实现一遍', () => {
    const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'ui-components.js'), 'utf8');
    const at = src.indexOf('function gwApiErr(');
    assert.ok(at > 0, '找不到 gwApiErr');
    const body = src.slice(at, src.indexOf('\n  }', at));
    assert.ok(/gwFailure\s*\(/.test(body),
      'gwApiErr 不再委托给 gwFailure —— 同一条通道又会出现两套读法，那正是 J72 的成因');
  });
}

// ══════════════════════════════════════════════════════════════════════════════

app.whenReady().then(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j72-j76-'));
  let win = null;
  try {
    runClassifierChecks();
    runShapeChecks();
    runCascadeChecks(tmpDir);
    runCascadeBehaviourChecks(tmpDir);

    win = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: false, offscreen: true },
    });
    // ⚠ 加载**真的** index.html：真 showToast、真 t()、真 HumanLabels、真 page-backup.js。
    // 登录流程会因为没有 window.api 而失败，但这不影响被测函数——它们在模块顶层就已挂上 window。
    await win.loadFile(path.join(root, 'src', 'renderer', 'index.html'));
    await new Promise((r) => setTimeout(r, 400));
    const ready = await win.webContents.executeJavaScript(
      '({ restore: typeof window.restoreBackup, del: typeof window._doDeleteWithCascade, '
      + 'failure: typeof window.gwFailure, toast: typeof window.showToast, labels: typeof window.HumanLabels })',
    );
    check('A0 前置：真渲染进程里被测函数与读取器都在（否则 A 段全是恒真）', () => {
      assert.strictEqual(ready.restore, 'function', 'window.restoreBackup 不在');
      assert.strictEqual(ready.del, 'function', 'window._doDeleteWithCascade 不在');
      assert.strictEqual(ready.failure, 'function', 'window.gwFailure 不在');
      assert.strictEqual(ready.toast, 'function', 'window.showToast 不在');
      assert.strictEqual(ready.labels, 'object', 'window.HumanLabels 不在');
    });
    if (ready.restore === 'function') await runRendererChecks(win);

    console.log(`[TC67-J72-J76-FAILURE-ENVELOPE] 通过 ${passed.length} 项`);
    passed.forEach((name) => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J72-J76-FAILURE-ENVELOPE] 失败 ${failed.length} 项`);
      failed.forEach((msg) => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J72-J76-FAILURE-ENVELOPE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { if (win) win.destroy(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(failed.length ? 1 : 0);
  }
});
