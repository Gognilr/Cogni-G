'use strict';

/**
 * V6.3 Q1：V6.1 顶部状态、术语与侧栏架构测试域（SA2/SA3/SE4A）。
 */
async function runShellNavigationUi({
  R, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SA2 V6.1 UX1 顶部状态栏去重');
  {
    const htmlSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'styles.css'), 'utf8');
    const appSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    const preloadSrcA2 = fs.readFileSync(path.join(R, 'src', 'main', 'preload.ts'), 'utf8');

    await t('SA2-1 顶部重复状态条及模式/ML/账套锚点已移除', () => {
      assert(!/id="runtimeStatusBar"/.test(htmlSrc), '顶部重复状态条不得保留');
      assert(!/id="rsbMode"/.test(htmlSrc), '顶部模式徽标锚点不得保留');
      assert(!/id="rsbMl"/.test(htmlSrc), '顶部 ML 状态锚点不得保留');
      assert(!/id="rsbLedger"/.test(htmlSrc), '顶部活动账套锚点不得保留');
    });

    await t('SA2-2 顶部状态条 CSS 与常驻 28px 布局占位已移除', () => {
      assert(!/\.runtime-status-bar\s*\{/.test(cssSrc), '顶部状态条 CSS 不得保留');
      assert(!/\.rsb-mode-badge/.test(cssSrc), '已删除的顶部模式徽标 CSS 不得保留');
      assert(!/#app\.layout-shell\s*\{\s*margin-top:\s*28px/.test(cssSrc), '普通布局不得再为顶部状态条让出 28px');
    });

    await t('SA2-3 沙箱警示横幅仍独立占位 28px，不受顶部栏删除影响', () => {
      assert(/body\.sandbox-active \.sandbox-banner\s*\{[^}]*display:\s*flex/.test(cssSrc), '沙箱警示横幅仍须可见');
      assert(/body\.sandbox-active #app\.layout-shell\s*\{[^}]*height:\s*calc\(100vh - 28px\)[^}]*margin-top:\s*28px/.test(cssSrc), '沙箱激活时应用仍须为警示横幅让出 28px');
      assert(!/margin-top:\s*56px/.test(cssSrc), '移除顶部栏后不得再保留 56px 双层占位');
    });

    await t('SA2-4 运行模式订阅仍驱动侧栏模式门，且不新增轮询', () => {
      assert(/window\.api\.runtime\.getMode\(\)/.test(appSrc), '必须调用 runtime.getMode 取初值');
      assert(/window\.api\.onRuntimeModeChanged\(/.test(appSrc), '必须订阅 onRuntimeModeChanged 推送');
      const modeFnStart = appSrc.indexOf('window.applyRuntimeModeBadge = function');
      const modeFnBody = appSrc.slice(modeFnStart, modeFnStart + 500);
      assert(/window\._runtimeMode\s*=\s*mode\s*\|\|\s*'DEVELOPMENT'/.test(modeFnBody), '运行模式仍须写入全局状态');
      assert(/applyTrainingCenterModeGate/.test(modeFnBody), '运行模式仍须驱动侧栏模式门');
      assert(!/getElementById\('rsbMode'\)/.test(appSrc), '不得再渲染已删除的顶部模式徽标');
      // 反面断言：不得把 runtime.getMode 放进既有 30s 定时器（window.startRuntimeStatusPolling 的 setInterval 体内）
      const pollFnStart = appSrc.indexOf('window.startRuntimeStatusPolling = function');
      const pollFnBody = appSrc.slice(pollFnStart, pollFnStart + 400);
      assert(!/runtime\.getMode/.test(pollFnBody), '运行模式不得被塞进既有轮询定时器，必须走推送订阅');
    });

    await t('SA2-5 ML 健康检测继续刷新底部状态栏，不再查询顶部锚点', () => {
      const mlBlockStart = appSrc.indexOf("var el = document.getElementById('statusMl')");
      const mlBlock = appSrc.slice(mlBlockStart, mlBlockStart + 1000);
      assert(/window\.api\.ml\.health\(\)/.test(mlBlock), '底部 ML 状态仍须调用健康检查');
      assert(/catch\s*\(e\)\s*\{[\s\S]*t\('ML服务: 异常'\)/.test(mlBlock), 'ML 探测失败仍须降级显示异常');
      assert(!/rsbMl|rsbEl/.test(mlBlock), 'ML 刷新不得再访问顶部状态条');
    });

    await t('SA2-6 删除顶部账套展示后不再把 econ.listBooks 塞进运行状态心跳', () => {
      const refreshStart = appSrc.indexOf('window.refreshRuntimeStatus = function');
      const refreshEnd = appSrc.indexOf('// 定时轮询 ML/外部模型状态', refreshStart);
      const refreshBody = appSrc.slice(refreshStart, refreshEnd);
      assert(!/econ\.listBooks/.test(refreshBody), '运行状态心跳不应再为已删除的顶部账套展示查库');
      assert(!/rsbLedger/.test(appSrc), '不得再访问顶部活动账套锚点');
    });

    await t('SA2-7 preload 继续暴露 runtime.getMode/onRuntimeModeChanged 只读接口', () => {
      assert(/getMode:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('runtime:getMode'\)/.test(preloadSrcA2), 'preload 缺 runtime.getMode');
      assert(/onRuntimeModeChanged:/.test(preloadSrcA2), 'preload 缺 onRuntimeModeChanged 订阅口');
    });

    await t('SA2-8 底部状态栏仍保留，运行健康信息没有被整体删除', () => {
      assert(/<div class="status-bar">/.test(htmlSrc), '底部状态栏必须保留');
      assert(/id="statusMl"/.test(htmlSrc), '底部 ML 状态锚点必须保留');
      assert(/id="statusMode"/.test(htmlSrc), '底部路由模式状态锚点必须保留');
    });

    await t('SA2-9 应用壳紧跟沙箱横幅，不留下顶部空容器', () => {
      assert(/id="sandboxBanner"[\s\S]*?<\/div>\s*<div id="app" class="layout-shell">/.test(htmlSrc), '沙箱横幅后应直接进入应用壳');
    });

    await t('SA2-10 渲染源码不存在已删除顶部栏的孤儿标识或三态徽标元数据', () => {
      const rendererShellSrc = htmlSrc + '\n' + cssSrc + '\n' + appSrc;
      assert(!/runtimeStatusBar|runtime-status-bar|rsbMode|rsbMl|rsbLedger|RSB_MODE_META/.test(rendererShellSrc), '顶部栏删除后不得残留孤儿标识或元数据');
    });
  }

  // ── V6.1 R2：面向用户的阶段任务代号清理与防回归 ──────────────────────────
  section('SA3 V6.1 R2 用户术语去阶段代号');
  {
    const enSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');
    const dgSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
    const pipelineShellSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-shell.js'), 'utf8');
    const evidenceDrawerSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'evidence-drawer.js'), 'utf8');
    const processGraphSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
    const mlMonitorSrcA3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');
    const packageSrcA3 = fs.readFileSync(path.join(R, 'package.json'), 'utf8');
    const gateSrcA3 = fs.readFileSync(path.join(R, 'scripts', 'user-facing-task-code-check.js'), 'utf8');

    await t('SA3-1 数据接入主流程使用稳定业务术语，不展示 H1/G4/F2', () => {
      const dataGatewayUserText = dgSrcA3 + '\n' + pipelineShellSrcA3 + '\n' + evidenceDrawerSrcA3;
      assert(/关联 \{b\} 个生产批次，已评估 \{a\} 个/.test(dataGatewayUserText), '质量门应使用生产批次与评估事实的业务表述');
      assert(/稳态与对齐/.test(dataGatewayUserText), '对齐空状态应直接说明所等待的业务结果');
      assert(/已确认生产批次/.test(dgSrcA3), '批次标题应使用生产批次业务名称');
      assert(/文件导入回执/.test(dataGatewayUserText), '文件导入事实必须统一显示为文件导入回执');
      assert(!/t\([^\r\n]*(?:H1|G4|F2)/.test(dataGatewayUserText), '数据接入用户文案不得展示阶段任务代号');
      assert(!/t\(['"](?:导入批次|暂无导入批次|已导入批次)/.test(dataGatewayUserText), '文件导入回执不得继续混称导入批次');
    });

    await t('SA3-2 模型、图谱、审计和变更详情去除已知阶段任务代号', () => {
      const userText = enSrcA3 + '\n' + processGraphSrcA3 + '\n' + mlMonitorSrcA3;
      const translatedCalls = (processGraphSrcA3 + '\n' + mlMonitorSrcA3).split(/\r?\n/).filter(line => /\bt\(/.test(line)).join('\n');
      assert(!/t\([^\r\n]*(?:G2 EWMA|G6 物性配置|P0-D3|P0-D4|P6-2|P6-6|P6-8|A3\/H4)/.test(translatedCalls), '跨页面 t() 用户文案不得残留已知阶段任务代号');
      assert(!/['"](?:当前模型没有可核验的 K4|G2 EWMA|G6 物性配置|实际流量字段（P0-D4|快照文件不存在（该版本可能在 P6-8)/.test(enSrcA3), 'i18n 用户键不得残留已知阶段任务代号');
      assert(/当前模型没有可核验的独立评估证据/.test(userText), '模型空状态应说明缺少独立评估证据');
      assert(/物性计算配置（可选）/.test(userText), '物性配置应使用稳定业务名称');
    });

    await t('SA3-3 可能透传的服务错误使用业务对象名称', () => {
      const serviceFiles = [
        'src/services/causal-benefit-attribution-service.ts',
        'src/services/model-card-service.ts',
        'src/services/model-registry-service.ts',
        'src/services/production-evidence-gate-service.ts'
      ];
      const serviceText = serviceFiles.map(file => fs.readFileSync(path.join(R, file), 'utf8')).join('\n');
      assert(!/['"`][^'"`\r\n]*(?:缺完整 M2|K4 独立评估|Q2 需要|M3 训练回执|M2 版本收据|完成 K2 六门)[^'"`\r\n]*['"`]/.test(serviceText), '服务消息不得把阶段任务代号透传给用户');
      assert(/训练版本收据/.test(serviceText), '模型注册错误应指向训练版本收据');
      assert(/完成六门工程验证后重新评估模型资格/.test(serviceText), '资格修复建议应使用业务含义');
    });

    await t('SA3-4 阶段代号门禁接入 verify，并对白名单业务代码保持兼容', () => {
      assert(/user-facing-task-code-check\.js/.test(packageSrcA3), 'verify 链必须接入阶段任务代号门禁');
      assert(/UI_ALLOWLIST[\s\S]*L3-工艺动态/.test(gateSrcA3), '六层上下文正式结构应显式列入白名单');
      assert(!/H101|P10|P50|P90/.test(gateSrcA3.match(/FORBIDDEN_CODE_RE\s*=\s*\/[^\n]+/)?.[0] || ''), '设备位号和统计分位数不得被误列为开发代号');
      assert(/P0-D3/.test(gateSrcA3) && /P6-8/.test(gateSrcA3), '门禁须覆盖已发现的复合阶段任务代号');
    });
  }

  // ── Batch 4B（P4-3 / P4-4）：侧栏信息架构重构（4 主线置顶 + 2 折叠组 + 三合一知识库 + 深链兼容）──
  section('SE4A 侧栏信息架构重构（4 主线 + 2 折叠组）');
  {
    const htmlSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'styles.css'), 'utf8');
    const enSrc = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

    const navMenuStart = htmlSrc.indexOf('<div class="nav-menu">');
    const navMenuEnd = htmlSrc.indexOf('sidebar-footer sidebar-user-bar');
    const navMenuBlock = htmlSrc.slice(navMenuStart, navMenuEnd);

    // 目标信息架构：4 主线常驻置顶 + 2 折叠组（工艺与推演默认展开、治理与系统默认折叠）
    const EXPECTED_PRIMARY = ['page-dashboard', 'page-data-gateway', 'page-task-center', 'page-insights'];
    const EXPECTED_GROUPS = [
      {
        key: 'process',
        title: '工艺与推演',
        defaultCollapsed: '0',
        pages: [
          'page-process-graph',
          'page-rules-center',
          'page-experience-center',
          'page-decision-center',
          'page-feedback-center',
          'page-scaleup-center',
          'page-economics-center',
        ],
      },
      {
        key: 'governance',
        title: '治理与系统',
        defaultCollapsed: '1',
        pages: [
          'page-ml-monitor',
          'page-audit-center',
          'page-training-center',
        ],
      },
    ];
    const EXPECTED_LABELS = {
      'page-dashboard': '驾驶舱',
      'page-data-gateway': '数据接入',
      'page-task-center': '分析任务',
      'page-insights': '数据洞察',
      'page-process-graph': '工艺组态',
      'page-rules-center': '规则与约束',
      'page-experience-center': '工艺知识库',
      'page-decision-center': '决策分析',
      'page-feedback-center': '反馈与验证',
      'page-scaleup-center': '放大推演',
      'page-economics-center': '经济推演',
      'page-ml-monitor': '模型治理',
      'page-audit-center': '保密与审计',
      'page-training-center': '沙盘培训',
    };
    // 业务 nav-item 基线（不含驾驶舱；page-case-review 已并入「工艺知识库」三合一入口，保留深链兼容）
    const EXPECTED_BUSINESS_IDS = [
      'page-data-gateway', 'page-task-center', 'page-insights',
      'page-process-graph', 'page-rules-center', 'page-experience-center',
      'page-decision-center', 'page-feedback-center', 'page-scaleup-center',
      'page-economics-center', 'page-ml-monitor', 'page-audit-center', 'page-training-center',
    ];

    await t('SE4A-1 侧栏共 4 主线 + 10 折叠项（含驾驶舱共 14 项；不含已合并的 page-case-review）', () => {
      const ids = [...navMenuBlock.matchAll(/class="nav-item[^"]*"[^>]*data-page="([^"]+)"/g)].map(m => m[1])
        .filter(id => id !== 'page-dashboard');
      assert(ids.length === 13, `业务 nav-item（不含驾驶舱）应为 13 个，实际 ${ids.length}`);
      assert(JSON.stringify([...ids].sort()) === JSON.stringify([...EXPECTED_BUSINESS_IDS].sort()), '业务 page id 集合与 Batch 4B 目标架构不一致');
      assert(!/data-page="page-case-review"/.test(navMenuBlock), 'page-case-review 已合并入工艺知识库，侧栏不应再留独立入口');
      assert(/id="page-case-review"/.test(htmlSrc), 'page-case-review 容器须保留以维持深链兼容');
    });

    await t('SE4A-2 许可证与模块门禁属性原样保留（data-feature="scaleup" / data-module="economics"）', () => {
      assert(/data-page="page-scaleup-center"\s+data-feature="scaleup"/.test(navMenuBlock), 'data-feature="scaleup" 键缺失或被移动');
      assert(/data-page="page-economics-center"\s+data-module="economics"/.test(navMenuBlock), 'data-module="economics" 键缺失或被移动');
      const otherIds = EXPECTED_BUSINESS_IDS.filter(id => id !== 'page-scaleup-center');
      for (const id of otherIds) {
        const re = new RegExp(`data-page="${id}"[^>]*data-feature=`);
        assert(!re.test(navMenuBlock), `${id} 不应被新增 data-feature 键`);
      }
    });

    await t('SE4A-3 4 主线零折叠 + 2 折叠组（工艺与推演默认展开、治理与系统默认折叠，禁下拉与 <details>）', () => {
      const sectionTitles = [...navMenuBlock.matchAll(/nav-section-title" data-i18n="([^"]+)"/g)].map(m => m[1]);
      assert(JSON.stringify(sectionTitles) === JSON.stringify(EXPECTED_GROUPS.map(g => g.title)), '2 个折叠组标题及顺序不符目标结构');
      assert(/class="nav-section nav-section-primary"/.test(navMenuBlock), '缺少日常主线置顶容器 nav-section-primary');
      for (const g of EXPECTED_GROUPS) {
        const re = new RegExp(`data-nav-group="${g.key}"\\s+data-default-collapsed="${g.defaultCollapsed}"`);
        assert(re.test(navMenuBlock), `折叠组 ${g.title} 默认折叠态不符（期望 ${g.defaultCollapsed}）`);
        const expanded = g.defaultCollapsed === '1' ? 'false' : 'true';
        const btnRe = new RegExp(`<button type="button" class="nav-group-toggle" data-nav-group="${g.key}" aria-expanded="${expanded}"`);
        assert(btnRe.test(navMenuBlock), `折叠组 ${g.title} 触发按钮 aria-expanded 初始值不符`);
      }
      assert(!/<select/i.test(navMenuBlock), '侧栏禁下拉（V5.1 既定偏好）');
      assert(!/<details/i.test(navMenuBlock), '侧栏禁 <details> 折叠容器');
    });

    await t('SE4A-4 组内菜单顺序与目标架构完全一致', () => {
      const primaryStart = navMenuBlock.indexOf('nav-section-primary');
      const firstGroupStart = navMenuBlock.indexOf('nav-section-collapsible');
      const primaryBlock = navMenuBlock.slice(primaryStart, firstGroupStart);
      const primaryIds = [...primaryBlock.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
      assert(JSON.stringify(primaryIds) === JSON.stringify(EXPECTED_PRIMARY), `主线 4 项顺序不符：${JSON.stringify(primaryIds)}`);

      const groupBlocks = navMenuBlock.split('<div class="nav-section nav-section-collapsible').slice(1);
      assert(groupBlocks.length === EXPECTED_GROUPS.length, `折叠组数应为 ${EXPECTED_GROUPS.length}`);
      groupBlocks.forEach((block, i) => {
        const ids = [...block.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
        assert(JSON.stringify(ids) === JSON.stringify(EXPECTED_GROUPS[i].pages), `折叠组（${EXPECTED_GROUPS[i].title}）内顺序不符：${JSON.stringify(ids)}`);
      });
    });

    await t('SE4A-5 显示名统一去"中心"后缀（侧栏 span 与 app.js pageTitles 双处一致，三合一入口为工艺知识库）', () => {
      for (const [pageId, label] of Object.entries(EXPECTED_LABELS)) {
        assert(!/中心$/.test(label), `${pageId} 目标显示名 ${label} 不应以"中心"结尾`);
        const navRe = new RegExp(`data-page="${pageId}"[^]*?<span data-i18n="${label}">${label}</span>`);
        assert(navRe.test(navMenuBlock), `侧栏 ${pageId} 显示名应为「${label}」`);
        if (pageId === 'page-insights') {
          assert(/'page-insights':\s*t\('数据洞察'\)/.test(appSrc), 'app.js pageTitles[page-insights] 应为「数据洞察」');
        } else {
          const titleRe = new RegExp(`'${pageId}':\\s*'${label}'`);
          assert(titleRe.test(appSrc), `app.js pageTitles[${pageId}] 应为「${label}」（topbar 标题须与侧栏一致）`);
        }
      }
    });

    await t('SE4A-6 反馈与验证 / 受控档模型治理 / page-case-review 深链兼容均保持有效', () => {
      assert(/data-page="page-feedback-center"[^]*?反馈与验证/.test(navMenuBlock), '"反馈结果"未改名为"反馈与验证"');
      assert(/'page-feedback-center':\s*'反馈与验证'/.test(appSrc), 'pageTitles 中反馈结果中心未改名');
      assert(/data-page="page-ml-monitor"[^>]*data-profile-gate="controlled"[^>]*style="display:none"[^]*?模型治理/.test(navMenuBlock), '模型治理必须是默认隐藏、仅受控档显示的 nav-item');
      assert(/id="page-ml-monitor"/.test(htmlSrc), '模型治理页面容器暂留');
      assert(/'page-ml-monitor':\s*'模型治理'/.test(appSrc), 'pageTitles 中 ML 服务监控中心未改名');
      assert(/pageId === 'page-case-review' && !isOperatorRole\(\) && window\.KnowledgeHub/.test(appSrc), 'switchPage 缺少 page-case-review 到工艺知识库 cases Tab 的深链兼容');
      assert(/knowledgeTab:\s*'cases'/.test(appSrc), 'page-case-review 深链必须切入 cases Tab');
    });

    await t('SE4A-7 沙盘培训 PRODUCTION 模式感知收敛：置灰 + 悬停说明，叠加于既有 H6 沙箱硬闸之上', () => {
      assert(/id="navTrainingCenter"/.test(htmlSrc), '沙盘培训 nav-item 缺少可寻址锚点');
      assert(/window\.applyTrainingCenterModeGate\s*=\s*function/.test(appSrc), '缺少模式感知收敛函数');
      assert(/window\._runtimeMode === 'PRODUCTION'/.test(appSrc), '收敛函数必须读取 A1 运行模式（PRODUCTION 判定）');
      assert(/classList\.toggle\('nav-item-mode-restricted',\s*restricted\)/.test(appSrc), '必须用置灰类而非 display:none 隐藏');
      assert(/\.nav-item\.nav-item-mode-restricted\s*\{[^}]*opacity/.test(cssSrc), 'CSS 置灰样式缺失');
      assert(/pageId === 'page-training-center' && window\._runtimeMode === 'PRODUCTION'/.test(appSrc), 'switchPage 缺少 PRODUCTION 下的直达拦截');
      assert(appSrc.includes("pageId === 'page-training-center' && !window._sandboxActive"), 'H6 训练沙箱硬闸不得被本任务修改');
      assert(/page\s*!==\s*'page-training-center'\s*\|\|\s*!!window\._sandboxActive/.test(appSrc), 'H6 沙箱显隐逻辑不得被本任务修改');
    });

    await t('SE4A-8 折叠记忆（localStorage）、切页自动展开与模式门联动均已接线', () => {
      const fnStart = appSrc.indexOf('window.applyRuntimeModeBadge = function');
      const fnBody = appSrc.slice(fnStart, fnStart + 900);
      assert(/applyTrainingCenterModeGate/.test(fnBody), 'applyRuntimeModeBadge 内未调用侧栏收敛函数');
      assert(!/setInterval/.test(fnBody), '不得为收敛引入新轮询');
      assert(/NAV_GROUP_STORAGE_PREFIX\s*=\s*'cognig_nav_group_'/.test(appSrc), '缺少折叠组 localStorage 键前缀');
      assert(/localStorage\.setItem\(NAV_GROUP_STORAGE_PREFIX/.test(appSrc) && /localStorage\.getItem\(NAV_GROUP_STORAGE_PREFIX/.test(appSrc), '折叠组须支持 localStorage 读写记忆');
      assert(/function ensureNavGroupExpandedForPage\(/.test(appSrc), '缺少切页自动展开所属折叠组函数');
      const switchStart = appSrc.indexOf('function switchPage(pageId, opts)');
      const switchEnd = appSrc.indexOf('function _renderCurrentPageInner', switchStart);
      const switchBody = appSrc.slice(switchStart, switchEnd);
      assert(/ensureNavGroupExpandedForPage\(pageId\)/.test(switchBody), 'switchPage 内须自动展开目标页所属折叠组');
      assert(/\.nav-section-collapsible\.is-collapsed \.nav-group-body\s*\{\s*display:\s*none;/.test(cssSrc), 'CSS 缺少折叠组隐藏规则');
    });

    await t('SE4A-9 i18n 词条齐备：2 个折叠组标题 + 14 项导航名 + 收敛提示与知识库副标题均已入 en.js（非空值）', () => {
      const requiredKeys = [
        '工艺与推演', '治理与系统',
        '驾驶舱', '数据接入', '分析任务', '数据洞察',
        '工艺组态', '规则与约束', '工艺知识库', '决策分析', '反馈与验证', '放大推演', '经济推演',
        '模型治理', '保密与审计', '沙盘培训',
        '正式数据模式下不可用',
        '专家经验 · 案例复盘 · SOP · 本地知识库',
      ];
      for (const key of requiredKeys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`['"]${escaped}['"]:\\s*['"][^'"]+['"]`);
        assert(re.test(enSrc), `en.js 缺失或空值 key：${key}`);
      }
    });

    await t('SE4A-10 旧词条未孤儿化：改名前的中文原文仍在页面内部/topbar 副标题等处被引用，未被误删', () => {
      const stillReferenced = [
        '数据导入中心',
        '经济效益推演中心',
        '研发放大推演中心',
        '沙盘培训中心',
      ];
      for (const oldText of stillReferenced) {
        assert(enSrc.includes(`'${oldText}':`) || enSrc.includes(`"${oldText}":`), `en.js 不应删除仍被引用的旧 key：${oldText}`);
      }
    });
  }

}

module.exports = { run: runShellNavigationUi };

