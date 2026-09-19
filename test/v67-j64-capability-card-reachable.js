'use strict';
/**
 * TC67-J64-CAPABILITY-CARD-REACHABLE
 * —— 驾驶舱的能力就绪度必须**用户看得到**，且首屏不得把"技术可运行"说成"已解锁"。
 *
 * 缺陷背景（2026-09-19 阶段 7 C4 装机实测）：产品里写好了 `_capabilityCard()`——
 * 8 项逐条、带 `quality_blockers`、带"补齐证据 →"、文案分
 * 「生产证据已就绪 / 仅技术可运行 / 未达到技术下限」三态。
 * 但它挂在 `#dashCapCard` 上，而那个 slot 只由 `_splitLayout()` 产出，
 * **`_splitLayout` 全文件零调用方** ⇒ 该卡永不进 DOM（实测 `.dash-cap-grid` 命中 0）。
 * 用户唯一看得到的是底部迷你卡那句「**2 / 8 项已解锁（25%）**」，
 * 其中 `unlocked = item.runnable`——**整句没有任何 `production_ready` 的表示**；
 * 按生产就绪口径当时实际是 **0 / 8**。
 * 服务层 ✅ → IPC ✅（`dashboard.ts` 注释还特地写着「unlocked 只代表技术可运行」）
 * → 渲染函数 ✅ → **布局函数零调用方**：死层又往外挪了一层。
 *
 * 判据守**能力**：
 *   ① 那个导致死层的布局函数已删（不是"再挂一个 slot 上去"）；
 *   ② 三态卡有**可达入口**：迷你卡带 action，action 已注册，处理器真的渲染那张卡；
 *   ③ 迷你卡的主数字是 `production_ready`，且**同时**露出技术可运行口径——
 *      两个口径谁也不许顶替谁；「已解锁」这种把技术下限说成能力可用的措辞不得复活。
 *
 * ⚠ 本门是**静态结构**判据。"界面真的渲染出来了"由装机复验脚本
 *   `docs/V6.7/取证/脚本/J64J69-装机复验.js` 用真 DOM 取证——IPC 取证证明不了界面活着。
 *
 * 用法：npx electron --no-sandbox test/v67-j64-capability-card-reachable.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

app.whenReady().then(() => {
  try {
    const dashPath = path.join(root, 'src', 'renderer', 'pages', 'page-dashboard.js');
    const src = fs.readFileSync(dashPath, 'utf8');

    /** 只数**代码行**上的出现次数：注释里提到函数名不算调用。 */
    const codeOccurrences = (needle) => src.split(/\r?\n/)
      .filter(line => {
        const t = line.trim();
        return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && t.includes(needle);
      }).length;

    check('前置：读到的确实是驾驶舱源码（候选集非空，否则下面全是恒真）', () => {
      assert.ok(src.length > 20000, `文件只有 ${src.length} 字节，路径或读取有问题`);
      assert.ok(src.includes('_capabilityCard'), '驾驶舱里应当有能力卡渲染函数');
    });

    // ── ① 死层根因已消除 ───────────────────────────────────────────────────
    check('① 导致死层的 `_splitLayout` 已删（它零调用方，却是 #dashCapCard 的唯一产出处）', () => {
      assert.strictEqual(codeOccurrences('_splitLayout'), 0,
        '`_splitLayout` 仍在：它没有调用方，留着就等于留着一条死布局路径');
    });
    check('① `#dashCapCard` 这个永不进 DOM 的 slot 已不再被产出', () => {
      assert.strictEqual(codeOccurrences("id=\"dashCapCard\""), 0,
        '仍在产出一个没人挂载的 slot');
    });

    // ── ② 三态卡有可达入口 ─────────────────────────────────────────────────
    check('② 迷你卡带打开详情的 action', () => {
      assert.ok(src.includes("gwAction('dash.openCapabilityDetail')"),
        '#dashCapMini 必须可点击打开能力详情');
    });
    check('② 该 action 已注册（挂了按钮没注册处理器＝点了没反应，本仓库吃过这个亏）', () => {
      assert.ok(/'dash\.openCapabilityDetail':\s*function/.test(src), '必须在 gwRegisterActions 里注册');
    });
    check('② 处理器真的渲染那张三态卡（不是只弹个空抽屉）', () => {
      const at = src.indexOf('window.dashOpenCapabilityDetail');
      assert.ok(at > 0, '缺少详情抽屉实现');
      const body = src.slice(at, at + 1600);
      assert.ok(/gwDrawer\(/.test(body), '应当用抽屉承载');
      assert.ok(/_capabilityCard\(capData\)/.test(body),
        '抽屉必须渲染 `_capabilityCard`——那张写好的 8 项三态卡才是本条要救活的东西');
    });
    check('② `_capabilityCard` 现在确有调用方（此前 4 处出现里没有一处真的进 DOM）', () => {
      assert.ok(codeOccurrences('_capabilityCard(capData)') >= 1, '三态卡仍无人调用');
    });

    // ── ③ 迷你卡口径诚实 ───────────────────────────────────────────────────
    const miniAt = src.indexOf('function _capabilityMiniContent');
    check('③ 前置：找得到迷你卡实现', () => { assert.ok(miniAt > 0, '缺少 `_capabilityMiniContent`'); });
    const mini = src.slice(miniAt, miniAt + 1800);
    check('③ **主判据**：主数字取 production_ready，不是 runnable', () => {
      // ⚠ 对空白不敏感：门守的是"主数字取哪个口径"，不是 `function(i)` 有没有空格。
      //   把排版写死会让一条好判据因一次无关的格式改动变红——那是守实现不是守能力。
      assert.ok(/var\s+productionReady\s*=\s*items\.filter\([^)]*\)\s*\{\s*return\s+i\.production_ready\s*===\s*true;/.test(mini),
        '主数字必须是生产就绪数');
      assert.ok(!/var\s+unlocked\s*=\s*items\.filter\([^)]*\)\s*\{\s*return\s+i\.unlocked;/.test(mini),
        '不得退回用 `unlocked`（= runnable）当主数字');
    });
    check('③ 技术可运行口径**同时**露面（两个口径谁也不许顶替谁）', () => {
      assert.ok(/var\s+runnable\s*=\s*items\.filter\([^)]*\)\s*\{\s*return\s+i\.runnable\s*===\s*true;/.test(mini),
        '必须同时算出技术可运行数');
      assert.ok(/技术可运行 \{n\} \/ \{total\}/.test(mini), '副行必须把技术可运行口径写出来');
    });
    check('③ 「已解锁」这种把技术下限说成能力可用的措辞不得复活', () => {
      assert.ok(!/项已解锁/.test(mini),
        '迷你卡不得再用「N 项已解锁」——那个 N 是 runnable，说的却像"能力可用了"');
    });

    // ── 服务端口径本来就是对的：确认没被顺手改坏 ───────────────────────────
    const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'dashboard.ts'), 'utf8');
    check('服务端仍同时下发 runnable 与 production_ready（界面口径的事实来源）', () => {
      assert.ok(/runnable: derived\.runnable/.test(ipcSrc));
      assert.ok(/production_ready: derived\.production_ready/.test(ipcSrc));
      assert.ok(/unlocked: derived\.runnable/.test(ipcSrc),
        'unlocked 仍是 runnable 的别名——正因为如此，界面才不能拿它当"已解锁"讲');
    });

    console.log(`[TC67-J64-CAPABILITY-CARD-REACHABLE] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J64-CAPABILITY-CARD-REACHABLE] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J64-CAPABILITY-CARD-REACHABLE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    app.exit(failed.length ? 1 : 0);
  }
});
