'use strict';
/**
 * TC67-J70-DASHBOARD-DATA-CONSUMED
 * —— 驾驶舱**拉回来的每一项数据都必须有渲染消费方**；知识底座那五行统计必须看得到。
 *
 * 缺陷背景（2026-09-19 修 J64 时照出来的）：`_assetsCard()` 渲染五行资产统计
 * （精炼语料 / 训练样本 A·B·C / 图谱节点·边 / 字段字典 / 约束规则库），原本挂在
 * `_splitLayout()` 的第二栏；F1 四行网格启用后 `_splitLayout` 零调用方，
 * J64 删掉它时 `_assetsCard` 随之彻底失去调用方。
 *
 * **比"渲染函数死掉"更难看的事**：`corpusSt` / `sampleSt` / `ruleCount` 只有它消费，
 * 于是 `_fetchCorpusStats` / `_fetchSampleStats` / `_fetchRuleCount` 这三次 IPC
 * **每次进驾驶舱都照打、结果直接丢掉**——首屏热路径上白付的成本，而且界面上一个数都看不到。
 *
 * 判据守**能力**，而不是"`_assetsCard` 有没有人调用"：
 *   ① `Promise.allSettled` 里每一项 `_fetch*` 的结果变量，都必须在渲染函数里被真正用到
 *      —— 这条直接钉住"白打 IPC"这个形态。将来再有人删掉某张卡、留下 fetch，当场红；
 *   ② 那五行统计有**可达入口**（迷你卡带 action、action 已注册、处理器真渲染 `_assetsCard`）；
 *   ③ 改入口不得丢导航：工艺图谱在同页仍有入口。
 *
 * ⚠ 本门是静态结构判据。"抽屉真渲染出来了"由装机复验脚本用真 DOM 取证。
 *
 * 用法：npx electron --no-sandbox test/v67-j70-dashboard-data-consumed.js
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
    const lines = src.split(/\r?\n/);
    const isComment = (line) => {
      const t = line.trim();
      return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
    };
    /** 只数代码行的出现次数：注释里提到变量名不算消费。 */
    const codeHits = (needle) => lines.filter(l => !isComment(l) && l.includes(needle)).length;

    check('前置：读到的确实是驾驶舱源码（候选集非空，否则全是恒真）', () => {
      assert.ok(src.length > 20000, `文件只有 ${src.length} 字节，路径或读取有问题`);
      assert.ok(src.includes('Promise.allSettled'), '找不到主拉取批');
    });

    // ── ① 每一项 _fetch* 的结果都必须有人用 ────────────────────────────────
    // V6.7 J70：主拉取批已从「位置索引 + val(i)」改为「名字 + FETCHES 表」——
    // 位置索引增删一项就要手工重排后面全部下标，错一位是静默的（拿到别人的数据，界面照样渲染）。
    const batchAt = src.indexOf('var FETCHES = [');
    assert.ok(batchAt > 0, '找不到主拉取表 FETCHES');
    const batch = src.slice(batchAt, src.indexOf('];', batchAt));
    const entries = Array.from(batch.matchAll(/\['(\w+)',\s*(?:(_fetch[A-Za-z]+)|function)/g))
      .map(m => ({ name: m[1], fetch: m[2] || '(inline)' }));
    const fetched = entries.map(e => e.fetch).filter(f => f !== '(inline)');
    const resultVars = entries.map(e => e.name);
    check('① 前置：解析出了主拉取表（候选集非空且形状正确）', () => {
      assert.ok(fetched.length >= 10,
        `只解析出 ${fetched.length} 个拉取项（应 ≥ 10）：${JSON.stringify(fetched)}——解析退化了，本段会变恒真`);
      assert.ok(resultVars.length === entries.length && resultVars.length >= 10,
        `只解析出 ${resultVars.length} 个结果名：${JSON.stringify(resultVars)}`);
    });
    check('① 主拉取批不得退回位置索引（错一位是静默的）', () => {
      assert.ok(!/function val\(i\)\s*\{/.test(src),
        '不得再用 `val(i)` 按下标取值——增删一项就要手工重排全部下标');
      assert.ok(/d\[entry\[0\]\] = results\[i\]\.status === 'fulfilled'/.test(src),
        '必须按名装配结果');
    });

    check('①-a 保底：每个拉取项的结果名都被解构出来用（不是拉了只塞进字典里）', () => {
      // FETCHES 表里出现一次（声明）+ 解构一次（`var x = d.x`）= 2；再有消费才 > 2
      const orphan = resultVars.filter(v => codeHits(v) <= 2);
      assert.deepStrictEqual(orphan, [],
        '这些数据每次进驾驶舱都会拉一次、结果直接丢掉：' + JSON.stringify(orphan)
        + '。要么给它一个渲染出口，要么把那次拉取一并去掉。');
    });

    /**
     * ①-b **主判据**：渲染函数不得有"收了却没用"的形参。
     *
     * ⚠ 这条是本门第一版**漏掉**的要害。第一版只断言"结果变量出现过 > 1 次"，
     *   而 `_bottomMiniRow(scene, graphStats, corpusSt, sampleSt, dictCount, ruleCount, isOperator)`
     *   **收了那三个形参却一个都没用**——变量因此"出现过"，断言全绿，
     *   可那三次 IPC 照样白打。反例实测坐实：第一版在修复前也是绿的，它抓不住 J70。
     *   形参照收不用，正是这类浪费最常见的遮蔽物。
     */
    check('①-b **主判据**：渲染函数不得有未被使用的形参（形参照收不用＝数据白拉的遮蔽物）', () => {
      const offenders = [];
      const re = /function\s+(_[A-Za-z][\w$]*)\s*\(([^)]*)\)\s*\{/g;
      let m;
      let scanned = 0;
      while ((m = re.exec(src))) {
        const name = m[1];
        const params = m[2].split(',').map(s => s.trim()).filter(Boolean);
        if (!params.length) continue;
        // 函数体：从声明处的 `{` 做括号配对
        let depth = 0;
        let end = src.length;
        const start = re.lastIndex - 1;
        for (let j = start; j < src.length; j += 1) {
          const c = src[j];
          if (c === '{') depth += 1;
          else if (c === '}') { depth -= 1; if (depth === 0) { end = j; break; } }
        }
        const body = src.slice(start + 1, end);
        scanned += 1;
        for (const p of params) {
          if (p.startsWith('_')) continue;  // 下划线开头＝显式声明"故意不用"
          if (!new RegExp('\\b' + p.replace(/\$/g, '\\$') + '\\b').test(body)) {
            offenders.push(`${name}(${p})`);
          }
        }
      }
      assert.ok(scanned >= 15, `只扫到 ${scanned} 个带形参的渲染函数——扫描面退化，本条会变恒真`);
      assert.deepStrictEqual(offenders, [],
        '这些形参收了却没用，调用方会误以为"数据有人接"：' + JSON.stringify(offenders)
        + '。用不到就别收——否则它会一直遮着"这份数据其实没人显示"这个事实。');
    });

    /**
     * ①-c 缓存这一跳不许断：存进 `_dashAssetsCache` 的每个字段都必须被抽屉读出来渲染。
     * 没有这条，"抽屉不再渲染 `_assetsCard`"时缓存仍在、变量仍"有人用"，白拉照旧发生。
     */
    check('①-c 缓存的每个字段都被抽屉读出来（cache → render 这一跳不许断）', () => {
      const at = src.indexOf('_dashAssetsCache = {');
      assert.ok(at > 0, '找不到缓存赋值');
      const fields = (src.slice(at, src.indexOf('}', at)).match(/(\w+)\s*:/g) || [])
        .map(s => s.replace(':', '').trim());
      assert.ok(fields.length >= 5, `缓存字段只解析出 ${fields.length} 个（应 ≥ 5）：${JSON.stringify(fields)}`);
      const unread = fields.filter(f => !new RegExp('c\\.' + f + '\\b').test(src));
      assert.deepStrictEqual(unread, [],
        '这些字段存进了缓存却没人读出来渲染：' + JSON.stringify(unread)
        + '——存起来不等于显示出来，那三次 IPC 依旧白打。');
    });

    // ── ② 五行统计有可达入口 ───────────────────────────────────────────────
    check('② 知识底座迷你卡带打开详情的 action', () => {
      assert.ok(src.includes("gwAction('dash.openKnowledgeBaseDetail')"),
        '迷你卡必须可点击打开资产详情');
    });
    check('② 该 action 已注册（挂了按钮没注册处理器＝点了没反应）', () => {
      assert.ok(/'dash\.openKnowledgeBaseDetail':\s*function/.test(src), '必须在 gwRegisterActions 里注册');
    });
    check('② 处理器真的渲染 `_assetsCard`（不是只弹个空抽屉）', () => {
      const at = src.indexOf('window.dashOpenKnowledgeBaseDetail');
      assert.ok(at > 0, '缺少资产详情抽屉实现');
      const body = src.slice(at, at + 1800);
      assert.ok(/gwDrawer\(/.test(body), '应当用抽屉承载');
      assert.ok(/_assetsCard\(c\.graphStats, c\.corpusSt, c\.sampleSt, c\.dictCount, c\.ruleCount\)/.test(body),
        '抽屉必须渲染 `_assetsCard` 的五行统计——那才是本条要救活的东西');
    });
    check('② `_assetsCard` 现在确有调用方（此前零调用方）', () => {
      assert.ok(codeHits('_assetsCard(c.graphStats') >= 1, '`_assetsCard` 仍无人调用');
    });
    check('② 抽屉的数据来自渲染主流程的缓存（不再为一个抽屉重发一遍 IPC）', () => {
      assert.ok(/_dashAssetsCache = \{ graphStats: graphStats, corpusSt: corpusSt, sampleSt: sampleSt, dictCount: dictCount, ruleCount: ruleCount \}/.test(src),
        '主流程必须把这五项缓存下来');
      assert.ok(/var c = _dashAssetsCache;/.test(src), '抽屉必须读缓存');
    });

    /**
     * ②-d 「确实没有」与「取不到」不得画成同一个符号。
     *
     * 装机复验实测：训练样本那一行显示 `—`。追下去是**真的没有分类样本**
     * （T14 实测 `execution_feedbacks.sample_class` 全为 NULL），
     * 但旧写法"三层任一缺失就整行 `—`"让它和"这次调用失败"长得一模一样，
     * 看的人无从判断该不该去排查——本仓库在 `EVIDENCE_METRIC_UNAVAILABLE` 上吃过同一个亏。
     */
    check('②-d 训练样本行：拉到了就显示 0，只有拉取失败才是 `—`', () => {
      const at = src.indexOf("_assetRow(t('训练样本");
      assert.ok(at > 0, '找不到训练样本那一行');
      const seg = src.slice(at - 200, at + 400);
      assert.ok(/sampleSt\s*\?\s*\(_fmt\(sampleSt\.A \|\| 0\)/.test(seg),
        '必须按"拉到了就逐层显示、没有就是 0"渲染');
      assert.ok(!/\(sA != null && sB != null && sC != null\)/.test(src),
        '不得退回"任一层缺失就整行 —"——那会把"确实没有"和"取不到"混成一个符号');
    });

    // ── ③ 改入口不得丢导航 ─────────────────────────────────────────────────
    check('③ 工艺图谱在驾驶舱仍有入口（迷你卡改成开抽屉，不能把这条导航弄丢）', () => {
      const n = codeHits("gwAction('dash.switchPage', 'page-process-graph')");
      assert.ok(n >= 2,
        `page-process-graph 的入口只剩 ${n} 处——迷你卡改用途后必须确认别处还进得去`);
    });
    check('③ 抽屉里补了「完整图谱 →」（原来那条导航的替代）', () => {
      const at = src.indexOf('window.dashOpenKnowledgeBaseDetail');
      const body = src.slice(at, at + 1800);
      assert.ok(/page-process-graph/.test(body), '抽屉里应当能跳到完整图谱');
    });

    console.log(`[TC67-J70-DASHBOARD-DATA-CONSUMED] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J70-DASHBOARD-DATA-CONSUMED] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J70-DASHBOARD-DATA-CONSUMED] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    app.exit(failed.length ? 1 : 0);
  }
});
