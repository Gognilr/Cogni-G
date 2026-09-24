'use strict';

/**
 * V6.4 U2 / U3 / U4 · 反例门（真实 Electron 窗口旅程 + 真实主进程 IPC）。
 *
 * U2（TC64-EXPR-LAYOUT）：表达式约束弹窗操作数曾用固定像素宽（150px/140px…），窄窗+大字号
 *   档位（--font-scale:1.42）下整行推挤出容器，出现横向溢出。反例锁住"页面不再横向溢出"
 *   这个性质本身，而不是某个具体像素值。
 *
 * U3（TC64-READINESS-CARD）：模型治理"能力就绪度"三卡曾各写各的骨架——失败分支比正常
 *   分支矮一大截，字号继承 body 的 13px 档而非同页其它面板的 11/12px 档。反例混合一张
 *   成功卡 + 一张失败卡，锁住"同行卡片等宽等高、字号与参照面板一致"这个性质。
 *
 * U4（TC64-TASK-CREATE）：①生产批次路径的 task_type/confidentiality_level/forced_routing_policy
 *   曾是硬编码写死，IPC schema 里根本没有这三个字段，前端传了也到不了后端——反例经真实
 *   IPC 验证这三项现在会真的落进新建任务行。②切换创建方式曾整体销毁重建 <dialog>，已填
 *   字段全部丢失——反例锁住"同一个 <dialog> 节点、标题不变、任务名称不丢"。
 *
 * 用法：node test/v64-u234-ui.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'U234 门管理员', username: 'u234admin', password: 'U234Gate@12345' };

const checks = [];
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-u234-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    try {
      await win.waitForFunction(() => {
        const hidden = (id) => { const node = document.getElementById(id); return !node || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden'; };
        return hidden('authOverlay') && hidden('startupOverlay');
        // waitForFunction(fn, arg, options)：options 放第 2 位会被当作 arg，超时回落默认 30s。
      }, undefined, { timeout: 90000 });
    } catch (error) {
      const postLoginState = await win.evaluate(() => {
        const readOverlay = id => {
          const node = document.getElementById(id);
          return node ? { display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility, opacity: getComputedStyle(node).opacity, className: node.className } : null;
        };
        const authError = document.getElementById('authError');
        const startupStep = document.getElementById('startupStep');
        return {
          auth: readOverlay('authOverlay'),
          startup: readOverlay('startupOverlay'),
          authError: authError ? { display: getComputedStyle(authError).display, text: authError.textContent } : null,
          startupStep: startupStep ? startupStep.textContent : null,
          page: window.currentPage || null,
          bodyText: (document.body && document.body.innerText || '').slice(0, 800),
        };
      }).catch(stateError => ({ captureError: String(stateError && stateError.message || stateError) }));
      throw new Error(`${error.message}; post-login state=${JSON.stringify(postLoginState)}; pageErrors=${JSON.stringify(pageErrors)}`);
    }
    // 首次使用向导会在登录后 ~900ms 自动弹出（app.js onboardingMaybeAutoShow），与本门要打开的
    // 创建任务/表达式约束弹窗抢 showModal，导致后续断言读到向导的标题而非目标弹窗。与 U2/U3/U4
    // 三项待验证的性质无关，提前标记"已看过"抑制它。
    await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch (e) { /* ignore */ } });
    // 兜底：showModal() 内部先给旧 <dialog> 加 .closing 再异步等 animationend 才移除，
    // 新 dialog 同一个 id 会立刻追加——测试环境常见 prefers-reduced-motion 使动画从不触发，
    // 旧节点永久滞留，document.getElementById('globalModal') 会命中它而不是新弹窗。
    // 与 U2/U3/U4 待验证的性质无关，每次打开目标弹窗前先清空所有残留节点。
    async function forceCleanModals() {
      await win.evaluate(() => {
        document.querySelectorAll('#globalModal').forEach((d) => {
          try { d.close && d.close(); } catch (e) { /* ignore */ }
          try { d.remove(); } catch (e) { /* ignore */ }
        });
      });
    }

    // ════════════════════════════════════════════════════════════════════
    // U4 ①/②——用 try/catch 包住整段旅程：旧代码下某个断言的前置步骤本身就可能
    // 超时/抛错（如缺少 #ctPathSection），若不捕获会中断整个脚本、吞掉后面 U2/U3
    // 的证据。旧代码下的任何中断本身就是"红"，作为一条 check 记录下来即可，
    // 不影响后续 U2/U3 旅程继续执行并给出各自独立的红/绿结果。
    // ════════════════════════════════════════════════════════════════════
    try {
    // U4 ①：生产批次路径的三个写死字段——先在主进程库里直接造一条可用生产批次
    // （与 test/v60-f3-production-batch-task.js 同款夹具），再走真实 IPC 创建任务，
    // 断言落库的 task_type/confidentiality_level/forced_routing_policy 是调用方传入
    // 的值，而不是旧代码里恒定的 CURRENT_OPTIMIZATION/NORMAL/null。
    const fixture = await app.evaluate(({ app: electronApp }) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const db = req(nodePath.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
      const now = new Date().toISOString();
      const assignee = db.prepare('SELECT id FROM users LIMIT 1').get();
      const assigneeUserId = assignee ? assignee.id : null;
      db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('u4-batch', 'U4-PC', 'process', 'U4-001', '2026-08-01T00:00:00.000Z', '2026-08-01T02:00:00.000Z', 'confirmed', 'A', now, now, now);
      db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
        VALUES (?,?,?,?,?,?,?,?)`).run('u4-window', 'u4-batch', 'U4-PC', '2026-08-01T00:00:00.000Z', '2026-08-01T02:00:00.000Z', 'steady', 0.9, now);
      db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code) VALUES (?,?,?)').run('u4_temp', 'U4 温度', 'U4-PC');
      db.prepare('INSERT INTO historian_import_batches (file_name,file_sha256,imported_at,status) VALUES (?,?,?,?)').run('u4.csv', 'u4sha', now, 'processed');
      const importBatchId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      db.prepare('INSERT INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)').run(importBatchId, 'u4_temp', '2026-08-01T00:30:00.000Z', 100);
      // D1（另一并行任务，⬜ 未完成，非本门范围）已把"权威证据快照自动发布"接进同一个
      // 建任务事务并 fail-closed：它要求逐字段的 task-usage 血缘同时证明值/单位/时间窗/
      // 批次/工艺全部匹配，而这条数据链（六步流水线→批次组装→血缘登记）正是 D1 自己
      // 尚待打通的前置事实（见 list.md D1 规格"当前 production_batches 为 0"）。
      // 本门要验证的是 U4 的性质——task_type/confidentiality_level/forced_routing_policy
      // 三个此前写死的字段现在是否真的从 IPC 入参落到任务行——与 D1 的快照发布逻辑正确
      // 与否无关。为避免在未完成的 D1 半成品上重新蹚一遍其校验细节，这里对同一 Electron
      // 主进程里已加载的 evidence-snapshot-autopublish 模块做定点桩替换（只换掉这一个
      // 导出函数，taskRepository/productionBatchTaskService 等其余真实代码路径不受影响），
      // 换成返回一个形状合规的快照结果，从而只隔离测试 U4 改动本身。
      const autopublishMod = req(nodePath.join(electronApp.getAppPath(), 'dist', 'services', 'evidence-snapshot-autopublish'));
      global.__u4OriginalAutopublish = autopublishMod.autopublishEvidenceSnapshot;
      autopublishMod.autopublishEvidenceSnapshot = function stubAutopublishForU4Gate() {
        return {
          snapshot_id: 'u4-gate-stub-snapshot',
          artifact_uid: 'u4-gate-stub-artifact',
          snapshot_sha256: '0'.repeat(64),
          timezone: 'UTC',
          timezone_source: 'fallback_utc',
          anchors: { graph: 'u4-stub', field_semantics: 'u4-stub', units: 'u4-stub', constraints: 'u4-stub' },
        };
      };
      return { assigneeUserId };
    });
    assert(fixture.assigneeUserId, '夹具必须能取到一个可用用户 id 作为责任人/执行人');

    const beforeSchemaJson = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
    check('IPC schema 现在声明了 task_type/confidentiality_level/forced_routing_policy（此前 schema 里根本没有这三个字段）', () => {
      const block = beforeSchemaJson.slice(beforeSchemaJson.indexOf("'task:createFromProductionBatch'"), beforeSchemaJson.indexOf("'task:createFromProductionBatch'") + 1500);
      assert.match(block, /task_type:\s*z\.nativeEnum/, 'schema 缺 task_type');
      assert.match(block, /confidentiality_level:\s*z\.nativeEnum/, 'schema 缺 confidentiality_level');
      assert.match(block, /forced_routing_policy:\s*z\.enum/, 'schema 缺 forced_routing_policy');
    });

    const created = await win.evaluate(async ({ assigneeUserId }) => {
      return window.api.task.createFromProductionBatch({
        batch_id: 'u4-batch',
        task_name: 'U4 反例门任务',
        responsible_user_id: assigneeUserId,
        executor_user_id: assigneeUserId,
        task_type: 'profit_max',
        confidentiality_level: 'core',
        forced_routing_policy: 'local_only',
        idempotency_key: 'u4-gate-' + Date.now(),
      });
    }, { assigneeUserId: fixture.assigneeUserId });
    check('带三项字段的真实 IPC 调用必须成功', () => {
      assert(created && created.ok === true && created.data && created.data.task_id, `期望 ipcOk，实得 ${JSON.stringify(created)}`);
    });

    const persisted = created && created.ok ? await app.evaluate(({ app: electronApp }, taskId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const db = req(nodePath.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
      return db.prepare('SELECT task_type,confidentiality_level,forced_routing_policy FROM analysis_tasks WHERE id=?').get(taskId);
    }, created.data.task_id) : null;
    check('落库的 task_type 是调用方传入值，不是旧写死的 current_optimization', () => {
      assert(persisted, '未查到新建任务行');
      assert.strictEqual(persisted.task_type, 'profit_max', `期望 profit_max，实得 ${persisted && persisted.task_type}`);
    });
    check('落库的 confidentiality_level 是调用方传入值，不是旧写死的 normal', () => {
      assert.strictEqual(persisted.confidentiality_level, 'core', `期望 core，实得 ${persisted && persisted.confidentiality_level}`);
    });
    check('落库的 forced_routing_policy 是调用方传入值，不是旧代码里根本不设的 null', () => {
      assert.strictEqual(persisted.forced_routing_policy, 'local_only', `期望 local_only，实得 ${persisted && persisted.forced_routing_policy}`);
    });
    await app.evaluate(({ app: electronApp }) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const autopublishMod = req(nodePath.join(electronApp.getAppPath(), 'dist', 'services', 'evidence-snapshot-autopublish'));
      if (global.__u4OriginalAutopublish) autopublishMod.autopublishEvidenceSnapshot = global.__u4OriginalAutopublish;
    });

    // ════════════════════════════════════════════════════════════════════
    // U4 ②：切换创建方式不销毁重建 <dialog>，标题与已填公共字段保留。
    // ════════════════════════════════════════════════════════════════════
    await win.evaluate(() => { window.switchPage('page-task-center'); });
    await win.waitForTimeout(200);
    await forceCleanModals();
    await win.evaluate(() => window.showCreateTaskModal());
    await win.waitForSelector('#ctName', { state: 'visible', timeout: 15000 });

    const beforeSwitch = await win.evaluate(() => {
      const dialog = document.getElementById('globalModal');
      dialog.setAttribute('data-u4-marker', 'same-node-proof');
      const nameEl = document.getElementById('ctName');
      nameEl.value = 'U4 弹窗切换不丢输入';
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        title: (document.querySelector('.modal-header h3') || {}).textContent || '',
        height: dialog.getBoundingClientRect().height,
      };
    });

    await win.evaluate(() => {
      const sel = document.getElementById('ctCreationPath');
      sel.value = 'production_batch';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // 路径专属区异步取数，等待 loading 骨架消失
    await win.waitForFunction(() => {
      const sec = document.getElementById('ctPathSection');
      return sec && !sec.querySelector('.spinner');
      // 同上：options 此前放在 arg 位，写的 15000 从未生效、实际一直是默认 30s。
      // 这里**保持既有的实际行为（30s）**，不借修参数位置之名把预算收紧到 15s——
      // 作者从未观察过 15s 下的表现，收紧属于新引入的风险，不是修复。
    }, undefined, { timeout: 30000 });

    const afterSwitch = await win.evaluate(() => {
      const dialog = document.getElementById('globalModal');
      return {
        sameNode: dialog.getAttribute('data-u4-marker') === 'same-node-proof',
        title: (document.querySelector('.modal-header h3') || {}).textContent || '',
        nameValue: (document.getElementById('ctName') || {}).value || '',
        height: dialog.getBoundingClientRect().height,
        hasBatchSelect: !!document.getElementById('ctProductionBatch'),
      };
    });
    check('切换创建方式后 <dialog> 是同一个节点——没有被 showModal/closeModal 销毁重建', () => {
      assert.strictEqual(afterSwitch.sameNode, true, '标记属性丢失，说明 dialog 节点被重建');
    });
    check('切换创建方式后标题不变（统一为「创建分析任务」）', () => {
      assert.strictEqual(afterSwitch.title, beforeSwitch.title);
      assert(afterSwitch.title.includes('创建分析任务'), `标题应为「创建分析任务」，实得 ${afterSwitch.title}`);
    });
    check('切换创建方式后任务名称仍在（此前会被整窗重建清空）', () => {
      assert.strictEqual(afterSwitch.nameValue, 'U4 弹窗切换不丢输入');
    });
    check('切换后出现生产批次路径专属字段', () => {
      assert.strictEqual(afterSwitch.hasBatchSelect, true);
    });
    check('弹窗高度变化在阈值内（min-height 消抖生效，不应剧烈跳变）', () => {
      const delta = Math.abs(afterSwitch.height - beforeSwitch.height);
      assert(delta < 260, `高度变化 ${delta}px 超出阈值`);
    });
    await win.evaluate(() => { if (typeof closeModal === 'function') closeModal(); });
    await win.waitForTimeout(200);
    } catch (error) {
      checks.push({ name: 'U4 旅程未跑完（异常中断，视为该旅程整体失败）', ok: false, error: String(error && error.message || error) });
    }

    // ════════════════════════════════════════════════════════════════════
    // U2：表达式约束弹窗——大字号档 + 较窄窗口下不得横向溢出。
    // ════════════════════════════════════════════════════════════════════
    try {
    await win.evaluate(() => { window.switchPage('page-rules-center'); });
    await win.waitForTimeout(300);
    await forceCleanModals();
    await win.evaluate(() => window.showExpressionRuleModal(0));
    await win.waitForSelector('#exprRowsContainer .expr-condition-row', { state: 'visible', timeout: 15000 });
    await win.evaluate(() => { if (typeof window._exprAddRow === 'function') window._exprAddRow(); });
    await win.evaluate(() => { document.body.setAttribute('data-font-size', 'large'); });
    await win.setViewportSize({ width: 1024, height: 700 });
    await win.waitForTimeout(250);

    const exprLayout = await win.evaluate(() => {
      const de = document.documentElement;
      const selects = Array.from(document.querySelectorAll('#exprRowsContainer select[id$="Field"]'));
      const overflowSelects = selects.filter(s => s.scrollWidth > s.clientWidth + 2);
      const noTitleSelects = selects.filter(s => !s.getAttribute('title') || !s.getAttribute('title').trim());
      return {
        bodyOverflow: de.scrollWidth > de.clientWidth + 2,
        bodyScrollW: de.scrollWidth,
        bodyClientW: de.clientWidth,
        selectCount: selects.length,
        overflowSelectCount: overflowSelects.length,
        noTitleSelectCount: noTitleSelects.length,
        fontScale: getComputedStyle(document.body).getPropertyValue('--font-scale').trim(),
      };
    });
    check('大字号档（--font-scale:1.42）+ 1024 宽窗口下，页面不得出现横向滚动', () => {
      assert.strictEqual(exprLayout.fontScale, '1.42', `字号档未生效，实得 ${exprLayout.fontScale}`);
      assert.strictEqual(exprLayout.bodyOverflow, false,
        `页面出现横向溢出：scrollWidth ${exprLayout.bodyScrollW} > clientWidth ${exprLayout.bodyClientW}`);
    });
    // 规格明确要求"字段 <select> 加 title"（承载被截断的全名）——旧代码从未设置过
    // 这个属性，是比"是否溢出"更直接、不受视口尺寸影响的红/绿判据。
    check('条件行内每个字段下拉都带非空 title（承载被截断的全名）', () => {
      assert(exprLayout.selectCount >= 2, `期望至少 2 个字段下拉，实得 ${exprLayout.selectCount}`);
      assert.strictEqual(exprLayout.noTitleSelectCount, 0, `有 ${exprLayout.noTitleSelectCount} 个字段下拉缺 title 属性`);
    });
    check('条件行内字段下拉的 scrollWidth 均不超过 clientWidth', () => {
      assert(exprLayout.selectCount >= 2, `期望至少 2 个字段下拉（两条条件行 × 左操作数），实得 ${exprLayout.selectCount}`);
      assert.strictEqual(exprLayout.overflowSelectCount, 0, `有 ${exprLayout.overflowSelectCount} 个字段下拉自身溢出`);
    });
    await win.evaluate(() => { document.body.setAttribute('data-font-size', 'normal'); if (typeof closeModal === 'function') closeModal(); });
    await win.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
    await win.waitForTimeout(200);
    } catch (error) {
      checks.push({ name: 'U2 旅程未跑完（异常中断，视为该旅程整体失败）', ok: false, error: String(error && error.message || error) });
    }

    // ════════════════════════════════════════════════════════════════════
    // U3：模型治理「能力就绪度」三卡——混合一张成功卡 + 一张失败卡，
    // 锁住"同行卡片等宽等高、字号跟随档位"。
    // ════════════════════════════════════════════════════════════════════
    try {
    await win.evaluate(() => { window.switchPage('page-ml-monitor'); });
    await win.waitForTimeout(300);
    await win.evaluate(() => {
      const successRow = {
        production_ready: true, runnable: true,
        effective_sample_count: 120, independent_batch_count: 6, time_span_days: 30,
        raw_material_domain_count: 3, operating_domain_count: 4,
        verified_labels_by_target: { yield: 80 },
        quality_blockers: [{ code: 'x', count: 1 }],
        next_actions: [{ label: 'y' }],
      };
      // window.api 由 contextBridge.exposeInMainWorld 暴露，页面上下文无法重新赋值其属性
      // （contextIsolation 深冻结）。page-ml-monitor.js 已改为经 window._mlReadinessGetFn
      // 间接调用（默认回退到 window.api.ml.readinessGet），这是纯页面变量，测试可控制。
      window._mlReadinessGetFn = async (params) => {
        if (params && params.capability === 'ml_train') return { ok: true, data: successRow };
        return { ok: false, error: { message: 'forced failure for U3 gate' } };
      };
      return window.mlRefreshReadiness();
    });
    await win.waitForFunction(() => {
      const panel = document.getElementById('mlReadinessPanel');
      return panel && panel.querySelectorAll('.ml-readiness-card').length === 3;
      // 同上：options 此前放在 arg 位，写的 15000 从未生效、实际一直是默认 30s。
      // 这里**保持既有的实际行为（30s）**，不借修参数位置之名把预算收紧到 15s——
      // 作者从未观察过 15s 下的表现，收紧属于新引入的风险，不是修复。
    }, undefined, { timeout: 30000 });

    const readinessLayout = await win.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#mlReadinessPanel .ml-readiness-card'));
      const rects = cards.map(c => c.getBoundingClientRect());
      const fontSizes = cards.map(c => getComputedStyle(c).fontSize);
      const fontScale = parseFloat(getComputedStyle(document.body).getPropertyValue('--font-scale')) || null;
      const stateTexts = cards.map(c => (c.querySelector('span[style*="color"]') || {}).textContent || '');
      return {
        count: cards.length,
        heights: rects.map(r => Math.round(r.height)),
        widths: rects.map(r => Math.round(r.width)),
        fontSizes,
        fontScale,
        stateTexts,
      };
    });
    check('三张就绪度卡片同时渲染，且真的是一张成功 + 两张强制失败（不是全部走同一分支）', () => {
      assert.strictEqual(readinessLayout.count, 3, `期望 3 张卡片，实得 ${readinessLayout.count}`);
      const successCount = readinessLayout.stateTexts.filter(s => s.includes('生产证据已就绪')).length;
      const failedCount = readinessLayout.stateTexts.filter(s => s.includes('就绪度暂不可用')).length;
      assert.strictEqual(successCount, 1, `期望 1 张成功卡，实得 ${successCount}（stateTexts=${JSON.stringify(readinessLayout.stateTexts)}）`);
      assert.strictEqual(failedCount, 2, `期望 2 张失败卡，实得 ${failedCount}（stateTexts=${JSON.stringify(readinessLayout.stateTexts)}）`);
    });
    check('同行三张卡片宽度两两相等', () => {
      const [a, b, c] = readinessLayout.widths;
      assert(Math.abs(a - b) <= 2 && Math.abs(b - c) <= 2, `宽度不等：${JSON.stringify(readinessLayout.widths)}`);
    });
    check('同行三张卡片高度两两相等（失败分支不再比成功分支矮一截）', () => {
      const [a, b, c] = readinessLayout.heights;
      assert(Math.abs(a - b) <= 2 && Math.abs(b - c) <= 2, `高度不等：${JSON.stringify(readinessLayout.heights)}`);
    });
    check('卡片字号一致，且等于 calc(12px * var(--font-scale)) 档位（不是继承 body 的 13px 档）', () => {
      const unique = Array.from(new Set(readinessLayout.fontSizes));
      assert.strictEqual(unique.length, 1, `卡片字号不一致：${JSON.stringify(readinessLayout.fontSizes)}`);
      assert(readinessLayout.fontScale, '未取到 --font-scale');
      const expected = Math.round(12 * readinessLayout.fontScale * 100) / 100 + 'px';
      assert.strictEqual(unique[0], expected, `卡片字号 ${unique[0]}，期望 ${expected}`);
    });
    await win.evaluate(() => { delete window._mlReadinessGetFn; });
    } catch (error) {
      checks.push({ name: 'U3 旅程未跑完（异常中断，视为该旅程整体失败）', ok: false, error: String(error && error.message || error) });
    }

    check('页面无未捕获错误', () => {
      assert.deepStrictEqual(pageErrors, [], `pageErrors=${JSON.stringify(pageErrors)}`);
    });
  } finally {
    if (app) { try { await app.close(); } catch (_) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  const failed = checks.filter(c => !c.ok);
  for (const c of checks) console.log(`${c.ok ? '  ✓' : '  ✗'} ${c.name}${c.ok ? '' : ` —— ${c.error}`}`);
  console.log(`[TC64-U234] ${checks.length - failed.length}/${checks.length} 通过`);
  // 退出码必须硬落：本文件 require('electron')，只设 process.exitCode 会被 app.quit()
  // 吞掉，断言失败仍 exit 0（2026-07-18 实测，scripts/test-exit-code-census.js 规则 A）。
  if (failed.length) { process.exitCode = 1; process.exit(1); }
}

main().catch(error => { console.error(error); process.exitCode = 1; process.exit(1); });
