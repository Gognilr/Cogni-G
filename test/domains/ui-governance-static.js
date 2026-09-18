'use strict';

/**
 * V6.3 Q1：旗舰授权、页面可达性与 action 委托静态测试域（FEAT01/PG01/ACT01）。
 */
async function runUiGovernanceStatic({
  R, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ── FEAT01 旗舰版特性清单不得漏键 ──────────────────────────────────────────
  // 背景：许可特性键有**两条彼此独立的消费路径**，漏键的症状完全不同：
  //   · 渲染层（index.html 的 data-feature / featureVisible()）——语义是
  //     「无证=全显；有证=按 features 白名单」(app.js:featureVisible)，漏键表现为
  //     **入口静默消失且零报错**。V5.1 G1 的 econ.advanced/scaleup/doe 三键就这么漏过，
  //     「工艺推演中心」「DOE 中心」「经济中心进阶 Tab」被关掉且反复复现。
  //   · 主进程（licenseService.requireFeature / requireFeatureIfLicensed）——硬边界，
  //     漏键表现为**入口还在、一点就报 FEATURE_NOT_LICENSED**。
  //
  // ⚠ V6.7 J1：本段原先**只扫渲染层**，而渲染层实际只消费 1 个键（scaleup）、主进程消费 10 个。
  //   于是"只在主进程硬挡"的键这道门结构性看不见——graph.retire 漏登记一直活到 2026-09-12
  //   首客验收前排查许可证签发链时才被发现。**门必须守"清单覆盖全部在用键"这个能力，
  //   而不是守"渲染层那一种实现"**，故扫描面扩到主进程。
  section('FEAT01 旗舰版许可证特性清单完整性（防新增功能键漏登记）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const mlSrc = pathx.join(repoRoot, 'scripts/make-license.js');
    const htmlPath = pathx.join(repoRoot, 'src/renderer/index.html');
    const appPath = pathx.join(repoRoot, 'src/renderer/app.js');
    const srcRoot = pathx.join(repoRoot, 'src');

    if (!fsx.existsSync(mlSrc) || !fsx.existsSync(htmlPath) || !fsx.existsSync(appPath)) {
      for (let _i = 0; _i < 3; _i++) skip('FEAT01 依赖文件缺失');
    } else {
      // 旗舰清单：截 LICENSE_CONFIG.features 数组字面量内的字符串
      const mlTxt = fsx.readFileSync(mlSrc, 'utf8');
      const featBlock = /features:\s*\[([\s\S]*?)\]/.exec(mlTxt);
      const flagship = new Set(
        featBlock ? (featBlock[1].match(/'([^']+)'/g) || []).map((s) => s.slice(1, -1)) : []
      );

      // ① 渲染层消费的键：index.html 的 data-feature + app.js/pages 的 featureVisible('x')
      const usedRenderer = new Set();
      for (const m of fsx.readFileSync(htmlPath, 'utf8').matchAll(/data-feature="([^"]+)"/g)) usedRenderer.add(m[1]);
      const scanDirs = [appPath, ...fsx.readdirSync(pathx.join(repoRoot, 'src/renderer/pages'))
        .filter((f) => f.endsWith('.js')).map((f) => pathx.join(repoRoot, 'src/renderer/pages', f))];
      for (const f of scanDirs) {
        for (const m of fsx.readFileSync(f, 'utf8').matchAll(/featureVisible\(\s*'([^']+)'\s*\)/g)) usedRenderer.add(m[1]);
      }

      // ② 主进程消费的键：src/ 下全部 .ts 的 requireFeature('x') / requireFeatureIfLicensed('x')。
      //    正则要求方法名后紧跟 `(` 加引号，所以 license-service.ts 里的**函数定义**
      //    （`requireFeature(feature: LicenseFeature)`）不会被误收进来。
      const tsFiles = [];
      (function walk(dir) {
        for (const entry of fsx.readdirSync(dir, { withFileTypes: true })) {
          const full = pathx.join(dir, entry.name);
          if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); }
          else if (entry.name.endsWith('.ts')) tsFiles.push(full);
        }
      })(srcRoot);
      const usedMain = new Set();
      for (const f of tsFiles) {
        for (const m of fsx.readFileSync(f, 'utf8').matchAll(/requireFeature(?:IfLicensed)?\(\s*'([^']+)'/g)) usedMain.add(m[1]);
      }

      await t('FEAT01-1 渲染层用到的每个功能键都在旗舰版清单内', async () => {
        assert(flagship.size > 0, 'make-license.js 的 features 清单解析为空——正则或文件结构变了');
        assert(usedRenderer.size > 0, '未从渲染层解析出任何功能键——扫描逻辑失效（避免空集假绿）');
        const missing = [...usedRenderer].filter((k) => !flagship.has(k));
        assert(missing.length === 0,
          `旗舰版清单漏键 ${missing.join(', ')} → 这些入口在旗舰授权下会【静默消失】。`
          + `请补进 scripts/make-license.js 的 LICENSE_CONFIG.features`);
      });

      await t('FEAT01-1b 主进程 requireFeature 用到的每个功能键都在旗舰版清单内', async () => {
        assert(flagship.size > 0, 'make-license.js 的 features 清单解析为空——正则或文件结构变了');
        // 空集假绿防线：主进程实测消费 10 个键，扫出的数量塌到个位数说明遍历或正则退化了。
        assert(usedMain.size >= 8,
          `只从主进程解析出 ${usedMain.size} 个功能键（应 ≥8）——扫描逻辑失效，`
          + `本段会变成恒真断言。检查 src/ 遍历与 requireFeature 正则`);
        const missing = [...usedMain].filter((k) => !flagship.has(k));
        assert(missing.length === 0,
          `旗舰版清单漏键 ${missing.join(', ')} → 这些功能在旗舰授权下入口还在、`
          + `但一点就报 FEATURE_NOT_LICENSED。请补进 scripts/make-license.js 的 LICENSE_CONFIG.features`);
      });

      await t('FEAT01-1c 旗舰清单里的每个功能键都有中文名（不得裸机器键上屏）', async () => {
        // V6.7 J4：许可证页此前用**页面局部表** `_featureNames`，只有 8 个键、证里 12 个，
        // 于是 econ.advanced / scaleup / doe / graph.retire 四个裸键直接上屏
        // （违反共同契约 §二.1「人语优先」）。根因是"新增键有两个维护点、而第二个没有门"。
        // 中文名现登记在人语注册表 human-labels.js 的 ENUMS.licenseFeature，本段守它不漏。
        assert(flagship.size > 0, 'make-license.js 的 features 清单解析为空——正则或文件结构变了');
        const labelsSrc = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/human-labels.js'), 'utf8');
        const block = /licenseFeature:\s*\{([\s\S]*?)\n\s*\},/.exec(labelsSrc);
        assert(block, '人语注册表里找不到 ENUMS.licenseFeature——表被挪走或改名了，本段会变成恒真断言');
        const named = new Set((block[1].match(/'([^']+)'\s*:/g) || []).map((x) => x.replace(/['\s:]/g, '')));
        assert(named.size >= 8,
          `只解析出 ${named.size} 个已登记键（应 ≥8）——解析退化，本段会变成恒真断言`);
        const missingName = [...flagship].filter((k) => !named.has(k));
        assert(missingName.length === 0,
          `许可特性键缺中文名 ${missingName.join(', ')} → 许可证页会把这些【裸机器键】直接上屏。`
          + '请补进 src/renderer/human-labels.js 的 ENUMS.licenseFeature');
        // 页面必须真的走注册表，不许再养局部映射表（否则补了注册表也没人读）。
        const pageSrc = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/pages/page-license-center.js'), 'utf8');
        assert(/enumLabel\(\s*'licenseFeature'/.test(pageSrc),
          "许可证页必须用 HumanLabels.enumLabel('licenseFeature', …) 取中文名");
        assert(!/_featureNames\s*=/.test(pageSrc),
          '许可证页不得再维护局部特性名映射表——那正是 J4 漏键的根因');
      });

      await t('FEAT01-2 四个历史漏登记键必须在清单内（回归钉）', async () => {
        // 前三个来自 V5.1 G1（渲染层显隐），graph.retire 来自 V6.7 J1（主进程硬挡）。
        for (const k of ['econ.advanced', 'scaleup', 'doe', 'graph.retire']) {
          assert(flagship.has(k), `'${k}' 不在旗舰清单——这正是"菜单又没了"/"一点就报未授权"的根因`);
        }
      });
    }
  }

  // ── PG01 页面渲染函数可达性 ────────────────────────────────────────────────
  // 背景：page-process-graph 的脚本不在 index.html 里（X6 体积大，走 _pageRuntimeScripts
  // 懒加载）。而登录时的「恢复上次停留页面」绕过 switchPage 直接调 renderCurrentPage()，
  // ensurePageRuntime 从未执行 → `renderProcessGraph is not defined` → 被登录外层 catch
  // 吞掉 → 启动遮罩永不消失。用户表现为「登录后卡在进度条」，且界面上看不到任何报错。
  // 本段静态核对：renderCurrentPage 分派的每个渲染函数，要么静态可达，要么其页面已登记懒加载。
  section('PG01 页面渲染函数可达性（静态加载 或 已登记懒加载，二者必居其一）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const appPath = pathx.join(repoRoot, 'src/renderer/app.js');
    const htmlPath = pathx.join(repoRoot, 'src/renderer/index.html');

    if (!fsx.existsSync(appPath) || !fsx.existsSync(htmlPath)) {
      for (let _i = 0; _i < 2; _i++) skip('PG01 依赖文件缺失');
    } else {
      const appTxt = fsx.readFileSync(appPath, 'utf8');
      const htmlTxt = fsx.readFileSync(htmlPath, 'utf8');

      // 1) renderCurrentPage 分派表：pageId → 渲染函数名
      const innerIdx = appTxt.indexOf('function _renderCurrentPageInner');
      const body = innerIdx >= 0 ? appTxt.slice(innerIdx, innerIdx + 4000) : '';
      const dispatch = [...body.matchAll(/case\s+'([\w-]+)':\s*(\w+)\(\)/g)].map((m) => ({ page: m[1], fn: m[2] }));

      // 2) 静态加载的脚本里定义了哪些函数
      const staticScripts = [...htmlTxt.matchAll(/src="(pages\/[^"]+)"/g)].map((m) => m[1]);
      const definedStatic = new Set();
      const collect = (txt) => {
        for (const m of txt.matchAll(/(?:async\s+)?function\s+(\w+)\s*\(/g)) definedStatic.add(m[1]);
        for (const m of txt.matchAll(/window\.(\w+)\s*=\s*(?:async\s*)?function/g)) definedStatic.add(m[1]);
      };
      collect(appTxt);
      for (const s of staticScripts) {
        const p = pathx.join(repoRoot, 'src/renderer', s);
        if (fsx.existsSync(p)) collect(fsx.readFileSync(p, 'utf8'));
      }

      // 3) 已登记懒加载的页面
      const rtIdx = appTxt.indexOf('var _pageRuntimeScripts');
      const rtBlock = rtIdx >= 0 ? appTxt.slice(rtIdx, appTxt.indexOf('};', rtIdx)) : '';
      const lazyPages = new Set([...rtBlock.matchAll(/'([\w-]+)':\s*\[/g)].map((m) => m[1]));

      await t('PG01-1 每个分派的渲染函数：静态可达 或 页面已登记懒加载', async () => {
        assert(dispatch.length > 10, `renderCurrentPage 分派表只解析到 ${dispatch.length} 条——解析失效（防空集假绿）`);
        assert(definedStatic.size > 50, `静态函数集只有 ${definedStatic.size} 个——扫描失效（防空集假绿）`);
        const broken = dispatch.filter((d) => !definedStatic.has(d.fn) && !lazyPages.has(d.page));
        assert(broken.length === 0,
          '以下页面的渲染函数既非静态可达、其页面也未登记到 _pageRuntimeScripts，'
          + `进入即 "xxx is not defined"：\n  ${broken.map((d) => `${d.page} → ${d.fn}()`).join('\n  ')}`);
      });

      await t('PG01-2 renderCurrentPage 必须为懒加载页先备依赖（回归钉）', async () => {
        // 只补登录路径是不够的——任何绕过 switchPage 的调用方都会踩同一颗雷。
        const wrapper = /function renderCurrentPage\(\)\s*\{[\s\S]{0,600}?ensurePageRuntime\(currentPage\)/.test(appTxt);
        assert(wrapper, 'renderCurrentPage 未对 _pageRuntimeScripts 登记的页面调用 ensurePageRuntime——'
          + '「恢复上次停留页面」等绕过 switchPage 的路径会再次触发「登录后卡在进度条」');
        assert(lazyPages.has('page-process-graph'), 'page-process-graph 应登记在 _pageRuntimeScripts');
      });
    }
  }

  // ── ACT01：一个元素只能挂一个 data-action ────────────────────────────────
  // 背景（2026-07-20 实测 bug）：离线结果导入弹窗的拾取区同时写了
  //   gwAction('task.pickOfflineResultFile') + gwAction.on('mouseover',…) + gwAction.on('mouseout',…)
  // 三个调用各自产出一份 data-action / data-action-event，拼在同一个 <div> 上。
  // HTML 规范对重复属性是「保留第一个、其余静默丢弃」，于是该元素实际变成
  //   data-action="task.pickOfflineResultFile"（第 1 个）+ data-action-event="mouseover"（第 2 个）
  // → 委托层判定 bound===eventType 成立 → **鼠标划过就弹文件选择框**，而点击反而永不触发。
  // 这类缺陷无任何报错，纯靠肉眼撞见，故必须静态锁死。
  section('ACT01 委托 action 唯一性（同一标签内禁止多个 gwAction）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const scanDirs = ['src/renderer/pages', 'src/renderer'];

    // 已知安全的例外：三元互斥（运行时只会产出其中一个 action）。
    // 形如 (isBound ? gwAction(A) : (clickable ? gwAction(B) : ''))
    const ALLOW = new Set(['src/renderer/pages/page-process-graph.js']);

    // 把 gwAction(...) / gwAction.on(...) 整体替换成标记（正确处理嵌套括号）
    const stripCalls = (src) => {
      let out = '', i = 0;
      for (;;) {
        const m = /gwAction(\.on)?\s*\(/.exec(src.slice(i));
        if (!m) { out += src.slice(i); break; }
        out += src.slice(i, i + m.index);
        let j = i + m.index + m[0].length, depth = 1;
        while (j < src.length && depth > 0) {
          const c = src[j];
          if (c === '(') depth++; else if (c === ')') depth--;
          j++;
        }
        out += '@@ACT@@'; i = j;
      }
      return out;
    };

    const files = [];
    for (const d of scanDirs) {
      const abs = pathx.join(repoRoot, d);
      if (!fsx.existsSync(abs)) continue;
      for (const f of fsx.readdirSync(abs)) {
        if (f.endsWith('.js')) files.push({ rel: `${d}/${f}`, abs: pathx.join(abs, f) });
      }
    }

    let tagsScanned = 0;
    const offenders = [];
    for (const f of files) {
      const flat = stripCalls(fsx.readFileSync(f.abs, 'utf8'))
        .replace(/['"]\s*\+\s*\n?\s*/g, '')
        .replace(/\n\s*\+\s*['"]/g, '')
        .replace(/['"]/g, '');
      for (const m of flat.matchAll(/<[a-zA-Z][^<>]*>/g)) {
        tagsScanned++;
        const n = (m[0].match(/@@ACT@@/g) || []).length;
        if (n > 1 && !ALLOW.has(f.rel)) {
          const line = (flat.slice(0, m.index).match(/\n/g) || []).length + 1;
          offenders.push(`${f.rel} 约行${line}（${n} 个）: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`);
        }
      }
    }

    await t('ACT01-1 同一标签内不得出现多个 gwAction（重复 data-action 会被 HTML 静默丢弃）', async () => {
      assert(files.length > 10, `只扫到 ${files.length} 个渲染层文件——扫描失效（防空集假绿）`);
      assert(tagsScanned > 500, `只解析到 ${tagsScanned} 个标签——解析失效（防空集假绿）`);
      assert(offenders.length === 0,
        '以下标签挂了多个 data-action，浏览器只会保留第一个 name + 第一个 event，'
        + '造成「hover 触发了 click 的动作」这类静默错乱；hover 高亮请改用 CSS：\n  '
        + offenders.join('\n  '));
    });

    await t('ACT01-2 离线结果拾取区回归钉（hover 弹文件框）', async () => {
      const p = pathx.join(repoRoot, 'src/renderer/pages/page-task-center.js');
      const txt = fsx.readFileSync(p, 'utf8');
      const idx = txt.indexOf('id="offlineFilePickArea"');
      assert(idx > 0, '未找到 offlineFilePickArea——选择器漂移，测试失效');
      const tag = txt.slice(idx, idx + 400);
      assert(!/gwAction\.on\s*\(\s*['"]mouse/.test(tag),
        '拾取区又挂上了 mouseover/mouseout 的 gwAction——鼠标划过即弹文件选择框的 bug 会复发');
      const css = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/styles.css'), 'utf8');
      assert(/\.gw-filepick-area:hover/.test(css), 'hover 高亮的 CSS 兜底 .gw-filepick-area:hover 丢失');
    });
  }

}

module.exports = { run: runUiGovernanceStatic };
