'use strict';

/**
 * V6.3 Q1：弹窗契约、服务层 i18n、现场复测与沙箱安全静态测试域（MDL01/I18N-SRV01/V59-UX02/V59-SAFE）。
 */
async function runPresentationSafetyRegression({
  R, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ── MDL01：showModal 第三参必须是 footer HTML 字符串 ─────────────────────
  // 背景（2026-07-20 实测 bug）：page-settings 的「设置超级密码」与「一键清库」、
  // page-task-data-editor 的图谱节点弹窗，都把 footer 写成了 [{label, onClick}] 对象数组。
  // showModal(app.js:498) 是 '<div class="modal-footer">' + footerHtml 的字符串拼接，
  // 对象数组会被 toString 成 **[object Object]** 直接上屏，且按钮没有任何事件——
  // 「设置超级密码」「一键清库」两个功能因此整个不可用，UI 上只看到一行 [object Object]。
  section('MDL01 showModal footer 类型（必须为 HTML 字符串）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const scanDirs = ['src/renderer/pages', 'src/renderer'];

    const files = [];
    for (const d of scanDirs) {
      const abs = pathx.join(repoRoot, d);
      if (!fsx.existsSync(abs)) continue;
      for (const f of fsx.readdirSync(abs)) {
        if (f.endsWith('.js')) files.push({ rel: `${d}/${f}`, abs: pathx.join(abs, f) });
      }
    }

    // 取 showModal( 调用的第三个顶层实参的首个字符：'[' 或 '{' 即为传错类型
    const thirdArgStart = (src, from) => {
      let depth = 0, commas = 0;
      for (let k = src.indexOf('(', from); k < src.length && k < from + 4000; k++) {
        const c = src[k];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return null; }
        else if (c === ',' && depth === 1) {
          commas++;
          if (commas === 2) return src.slice(k + 1, k + 40).trim();
        }
      }
      return null;
    };

    let callsScanned = 0;
    const offenders = [];
    for (const f of files) {
      const src = fsx.readFileSync(f.abs, 'utf8');
      for (const m of src.matchAll(/\bshowModal\s*\(/g)) {
        callsScanned++;
        const third = thirdArgStart(src, m.index);
        if (third && (third.startsWith('[') || third.startsWith('{'))) {
          const line = (src.slice(0, m.index).match(/\n/g) || []).length + 1;
          offenders.push(`${f.rel}:${line} → 第三参 ${third.replace(/\s+/g, ' ').slice(0, 60)}`);
        }
      }
    }

    await t('MDL01-1 showModal 第三参不得为数组/对象字面量', async () => {
      assert(callsScanned > 30, `只扫到 ${callsScanned} 处 showModal 调用——扫描失效（防空集假绿）`);
      assert(offenders.length === 0,
        'showModal 的 footer 只接受 HTML 字符串，传数组/对象会渲染成 [object Object] 且按钮无事件：\n  '
        + offenders.join('\n  ')
        + '\n  正确写法：拼 \'<button … \' + gwAction(\'x.y\') + \'>文案</button>\' 并注册 handler');
    });

    await t('MDL01-2 危险区两个弹窗按钮可用性回归钉', async () => {
      const p = pathx.join(repoRoot, 'src/renderer/pages/page-settings.js');
      const txt = fsx.readFileSync(p, 'utf8');
      for (const act of ['settings.submitSuperDevPassword', 'settings.submitClearDatabase']) {
        assert(txt.includes(`gwAction('${act}')`), `${act} 的按钮未通过 gwAction 渲染`);
        assert(new RegExp(`'${act.replace('.', '\\.')}':\\s*function`).test(txt), `${act} 未注册 handler——按钮点了没反应`);
      }
    });
  }

  // ── I18N-SRV01：服务层中文提示只降不升（V5.9-U5）─────────────────────────
  // 背景：economic-calc-service / scaleup-service 过去把中文拼成成品串塞进 warnings，
  // 渲染层原样上屏，英文模式永远是中文（老板 2026-07-20 实测第 3、4 条）。U5 改为
  // createWarnCollector 双写（warnings 中文串 + warning_items 结构化），渲染层用 t(tpl,params)
  // 翻译。本段按文件基线锁 `warnings.push('中文…')` 数量**只降不升**，防止后续又直接塞成品中文。
  section('I18N-SRV01 服务层中文提示基线（warnings.push 直传只降不升）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    // V5.9-U9 已把碳排与放大全部分支收口；三服务裸 push 基线均为 0。
    const BASELINE = {
      'src/services/economic-calc-service.ts': 0,
      'src/services/carbon-accounting-service.ts': 0,
      'src/services/scaleup-service.ts': 0,
    };
    // 只统计 push 字符串/模板字面量字面量（'…' 或 `…`）——不含变量拼接的另算，但模板串本身即回潮面
    const RE = /warnings\.push\(\s*['`]/g;
    await t('I18N-SRV01-1 服务层 warnings.push 中文直传数量不得超基线', async () => {
      let checked = 0;
      const over = [];
      for (const [rel, base] of Object.entries(BASELINE)) {
        const abs = pathx.join(repoRoot, rel);
        assert(fsx.existsSync(abs), `${rel} 不存在——路径漂移，守卫失效`);
        const src = fsx.readFileSync(abs, 'utf8');
        const n = (src.match(RE) || []).length;
        checked++;
        if (n > base) over.push(`${rel}: ${n} > 基线 ${base}（新增了直接 push 中文的提示，请改用 createWarnCollector 双写）`);
      }
      assert(checked === Object.keys(BASELINE).length, '基线文件数不符——守卫空转');
      assert(over.length === 0, over.join('\n  '));
    });
    await t('I18N-SRV01-2 结构化双写机制在位（createWarnCollector 被两服务使用）', async () => {
      for (const rel of ['src/services/economic-calc-service.ts', 'src/services/carbon-accounting-service.ts', 'src/services/scaleup-service.ts']) {
        const src = fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');
        assert(/createWarnCollector\(/.test(src), `${rel} 未使用 createWarnCollector——U5 双写机制被移除，英文态提示会回退中文`);
      }
      // 渲染层翻译助手在位
      const uic = fsx.readFileSync(pathx.join(repoRoot, 'src/renderer/pages/ui-components.js'), 'utf8');
      assert(/window\.gwSvcMsg\b/.test(uic) && /window\.gwSvcMsgList\b/.test(uic), 'ui-components 缺 gwSvcMsg/gwSvcMsgList 翻译助手');
    });
  }

  // ── V59-UX02：2026-07-22 字段/i18n/演示链路防回潮 ────────────────────────
  section('V59-UX02 现场复测字段语义与业务入口守卫');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const read = (rel) => fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');

    await t('V59-UX02-1 机理公式和 K 匿名字段均走人语化显示', async () => {
      const ml = read('src/renderer/pages/page-ml-monitor.js');
      const task = read('src/renderer/pages/page-task-center.js');
      // V6.8 S2-3（R18，2026-09-30）：机理发现页签整段删除，不再有前台展示机理公式的地方（S3 后台化）；
      // 守住「不会以裸 field_code 的形式重新出现」。
      assert(!/mlDiscoverRun|机理发现 \(SINDy\)|_buildAnalysisToolsTabHtml/.test(ml), 'R18：模型治理页不应再有机理发现入口');
      assert(/vulnerable_fields\.map\(function\(fc\).*fieldText\(fc/.test(task), '任务详情 K 匿名风险字段未通过字段元数据转换');
    });

    await t('V59-UX02-2 放大演示规模基准只写现行契约并兼容旧 L 键', async () => {
      const seed = read('src/main/db-seeds-demo.ts');
      assert(/volume_m3:\s*0\.005/.test(seed) && /batch_size_kg:\s*2/.test(seed), '演示三级档案未使用现行规模基准键');
      assert(!/\{\s*reactor_volume_l:\s*5/.test(seed), '演示种子仍在写 reactor_volume_l 旧键');
      const { scaleBasis, compareScaleBases } = require(path.join(R,'dist/services/scaleup-service'));
      const liters = JSON.stringify({reactor_volume_l:5});
      assertEq(scaleBasis(liters),0.005,'历史 L 键应换算为 m³');
      assertEq(scaleBasis('{"reactor_volume_l":5,"volume_m3":0.005}'),0.005,'一致的双键应兼容');
      for (const bad of ['{"reactor_volume_l":5,"volume_m3":5}','{"reactor_volume_l":0}','{"reactor_volume_l":"5L"}']) {
        assertEq(scaleBasis(bad),null,'冲突或不合法的规模基准不得采信');
      }
      assertEq(compareScaleBases(liters,'{"volume_m3":0.05}','小试','中试').ratio,10,'同维度换算后才能求倍数');
      const mixed = compareScaleBases(liters,'{"throughput_tph":20}','小试','中试');
      assert(mixed.ratio===null && mixed.incompatible,'容积与处理量不得跨量纲求比');
    });

    await t('V59-UX02-3 导入数据去向、经济演示回跳与培训工艺后果说明在位', async () => {
      const gateway = read('src/renderer/pages/page-data-gateway.js');
      const onboarding = read('src/renderer/pages/onboarding-wizard.js');
      const econ = read('src/renderer/pages/page-economics-center.js');
      const training = read('src/renderer/pages/page-training-center.js');
      assert(gateway.includes('数据去向与保密边界') && gateway.includes('不直接加入外部大模型提示'), '数据导入中心缺少模型参与/外发边界说明');
      assert(/destination\s*=\s*_ow\.sourcePage/.test(onboarding), '首启向导仍固定跳任务中心');
      assert(econ.includes("onboardingOpenFromEmpty('page-economics-center','economics')"), '经济中心演示入口未携带来源页');
      assert(training.includes('安全、质量与设备后果') && training.includes('辅助指标：经济与能耗影响'), '沙盘培训仍以经济卡为核心，工艺后果流程缺失');
    });

    await t('V59-UX02-4 表达式约束和核算降级提示具备英文结构化契约', async () => {
      const expr = read('src/services/expression-rule-service.ts');
      const rule = read('src/services/rule-engine-service.ts');
      const econ = read('src/renderer/pages/page-economics-center.js');
      const scaleupPage = read('src/renderer/pages/page-scaleup-center.js');
      // V6.4 O64-4：模型治理页的诊断/因果 Tab 已搬到 pages/ml-monitor/ 下，
      // 本断言守的是"该页代码里存在这段渲染边界"，故按目录读全量（见 dashboard-diagnostics 同处理）。
      const mlPage = [
        read('src/renderer/pages/page-ml-monitor.js'),
        ...fsx.readdirSync(pathx.join(repoRoot, 'src/renderer/pages/ml-monitor'))
          .filter(f => f.endsWith('.js'))
          .map(f => read('src/renderer/pages/ml-monitor/' + f)),
      ].join('\n');
      const gatewayPage = read('src/renderer/pages/page-data-gateway.js');
      const scaleupService = read('src/services/scaleup-service.ts');
      const historianService = read('src/services/historian-import-service.ts');
      const carbon = read('src/services/carbon-accounting-service.ts');
      const en = read('src/renderer/locales/en.js');
      assert(expr.includes('describeExprAstEn') && expr.includes('description_en:'), '表达式规则缺英文人语描述');
      assert(rule.includes('rule_description_en:') && econ.includes('v.rule_description_en'), 'What-if 未透传/消费英文表达式约束');
      assert(scaleupPage.includes('f.note_en ? f.note_en : f.note'), '放大风险列表未消费英文表达式约束说明');
      assert(carbon.includes('warning_items') && /createWarnCollector\(warnings, warningItems\)/.test(carbon), '碳排核算降级提示未结构化双写');
      assert(scaleupService.includes('ci_k_hint_item') && /gwSvcMsg\(hr\.ci_k_hint_item/.test(scaleupPage), 'CI 命中率建议仍以中文成品串直接上屏');
      assert(historianService.includes('warning_item') && /gwSvcMsg\(r\.data\.warning_item/.test(gatewayPage), '历史样本无标签警告仍以中文成品串直接上屏');
      assert(/scope:\s*evidence\.applicability\s*\?\s*t\(/.test(scaleupPage), '放大推演证据适用范围仍绕过 i18n 渲染边界');
      // V6.8 S2-3（R18，2026-09-30）：异常诊断页签整段删除，模型治理页不再渲染诊断证据（适用范围由后端随 S3 后台化处理）。
      assert(!/diagEvidence/.test(mlPage), 'R18：模型治理页不应再渲染异常诊断证据');
      for (const key of [
        'CI 名义覆盖≥80% 而实测命中率仅 {rate}%，区间偏窄，建议调大 scaleup_ci_k',
        '这些稳态窗未包含任何产品质量标签（产品/中间产物字段），仅特征入池不会训练出预测目标。建议先在「化验时滞配对」补标签后再训练。',
        '仅适用于本次放大 run 的预测、工况点、物理极值与图谱设计包络的风险筛查；不构成设备设计校核或放行结论。',
        '仅适用于当前所选症状、因果边与最多四跳路径的相对排序；不可替代根因确认。',
      ]) assert(en.includes(`'${key}':`), `en.js 缺服务外显消息翻译：${key}`);
    });

    await t('V59-UX02-5 危险按钮、许可证、图谱标签和局部滚动样式不回潮', async () => {
      const css = read('src/renderer/styles.css');
      const license = read('src/renderer/pages/page-license-center.js');
      const graph = read('src/renderer/pages/page-process-graph.js');
      const review = read('src/renderer/pages/page-case-review.js');
      const feedback = read('src/renderer/pages/page-feedback-center.js');
      assert(/\.light-theme \.gw-btn\.danger[\s\S]*color-mix/.test(css) && /\.eye-care-theme \.gw-btn\.danger[\s\S]*color-mix/.test(css), '亮色/护眼危险按钮仍可能回潮为深红实心底');
      assert(/data-panel-body[^\n]*display:flex;align-items:center/.test(license), '许可证顶部状态卡未使用标准内边距正文');
      // Z1 ㊻：原断言锁的是「描边宽 1.1」这个实现；现连线标签文字已去描边、底板改由主题 CSS 取色（运行态由普查 R5 逐标签验计算样式），
      // 这里守能力：不回潮粗描边，且标签文字无描边、底板随主题取色。
      assert(!/strokeWidth:\s*3[,.]/.test(graph), '图谱连线标签仍使用粗白描边');
      // 选择器写法可变（Z1 ㊾ 为压过「画布 text 防黑闪兜底灰」提高了特异度），守的是：文字取主文字色且无描边、底板取画布底色。
      // 特异度与计算样式由普查 R5 在真窗口里逐标签验。
      assert(/\.x6-edge-label text[^{]*\{[^}]*fill:\s*var\(--color-text-primary\)[^}]*stroke:\s*none/.test(css) && /\.x6-edge-label rect[^{]*\{[^}]*fill:\s*var\(--color-bg-base\)/.test(css), '图谱连线标签未随主题取色（文字描边 / 白底板回潮）');
      assert(/设备健康经济损失[\s\S]*?_renderCaseEquipmentLoss/.test(review) && /table-wrapper[^\n]*overflow-x:auto/.test(review), '设备损失表缺局部横向滚动');
      assert(!feedback.includes('onboardingOpenFromEmpty()'), '反馈中心空态仍暴露一键载入演示');
    });

    await t('V59-UX02-6 生命周期动作、汇聚分页、字典宽度和推演族分页在位', async () => {
      const scaleup = read('src/renderer/pages/page-scaleup-center.js');
      const scaleupIpc = read('src/main/ipc/scaleup.ts');
      const dashboardIpc = read('src/main/ipc/dashboard.ts');
      const attentionQuery = read('src/services/attention-query-service.ts');
      const attention = read('src/renderer/pages/page-attention-center.js');
      const graph = read('src/renderer/pages/page-process-graph.js');
      assert(scaleupIpc.includes("scaleup:getDeletionDisposition") && scaleup.includes('scaleupLifecycleAction'), '放大项目生命周期菜单未按事实证据选择删除/归档');
      assert(/LIMIT \? OFFSET \?/.test(attentionQuery) && dashboardIpc.includes('queryAttentionOutstanding') && attention.includes('_attnFilter.pageSize'), '分析发现汇聚未形成数据库分页闭环');
      assert(graph.includes('_PG_DICT_NAV_WIDTH') && graph.includes('_PG_DICT_VIEWPORT_GUTTER') && graph.includes('min-width:900px'), '字典抽屉未扣除导航与画布保留宽度');
      assert(scaleup.includes('_scaleupFamilyPageSize') && scaleup.includes('scaleup.familyNext'), '推演族速览缺分页状态或操作');
    });

    await t('V59-UX02-7 报告导出与 Toast 专项静态守卫', async () => {
      require(pathx.join(repoRoot, 'test', 'v59-report-export-toast.js'));
    });
  }

  // ── V5.9 U18/U25/U26/U27/U28/U29：模型/沙箱/恢复/主题安全守卫 ──────────────
  section('V59-SAFE 模型诊断与沙箱安全边界');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    const read = rel => fsx.readFileSync(pathx.join(repoRoot, rel), 'utf8');

    await t('V59-SAFE-1 沙箱克隆必须在线备份、核验后才写启动标记', async () => {
      const src = read('src/main/sandbox-mode.ts');
      assert(src.includes('await mainDb.backup(mainTarget)') && src.includes('await archiveDb.backup(archiveTarget)'), '主库/归档库必须使用 SQLite 在线备份');
      assert(src.includes("pragma('quick_check'") && src.includes('verifyDatabaseSnapshot(mainTarget'), '临时快照必须做 quick_check 和关键表计数核验');
      assert(src.indexOf('await cloneProductionToSandbox()') < src.indexOf('fs.writeFileSync(FLAG_FILE'), '克隆必须在写 active flag 前完成');
      assert(!/copyFileSync\(src, dst\)/.test(src), '禁止恢复为直接复制活 DB 文件');
      const ipcSrc = read('src/main/ipc/sandbox.ts');
      assert((ipcSrc.match(/ctx\.requireAdmin\(\)/g) || []).length >= 2, '进入/退出沙箱 IPC 都必须由主进程校验管理员身份');
    });

    await t('V59-SAFE-2 登录恢复与沙箱落点不得绕过页面门卫', async () => {
      const src = read('src/renderer/app.js');
      assert(!/currentPage\s*=\s*lastPage/.test(src), '禁止登录恢复直接赋 currentPage=lastPage');
      assert(src.includes('window.gwSafePageRestore.resolve'), '登录恢复必须复用可故障注入的 fail-closed 解析器');
      assert(src.includes("ADMIN_PAGES.indexOf(pageId) === -1") && src.includes("pageId !== 'page-training-center'"), '敏感页和非沙箱培训页必须从恢复候选中排除');
      assert(/page\s*!==\s*'page-training-center'\s*\|\|\s*!!window\._sandboxActive/.test(src), '培训中心左侧入口必须仅沙箱可见');
      assert(src.includes("'page-recycle-bin', 'page-training-center'"), '操作员在沙箱中必须能看到培训入口');
      assert(src.includes("pageId === 'page-training-center' && !window._sandboxActive"), '生产模式直达培训页必须 fail-closed');
    });

    await t('V59-SAFE-3 正式模型链路与共享主题基础设施在位', async () => {
      const cfg = read('src/services/model-config-service.ts');
      const transport = read('src/services/outbound/http-transport.ts');
      const protocol = read('src/services/outbound/provider-protocol.ts');
      const external = read('src/services/external-model-call-service.ts');
      const system = read('src/main/ipc/system.ts');
      const settingsControl = read('src/services/settings-control-service.ts');
      const runner = read('test/run-tests.js');
      assert(cfg.includes('normalizeProviderEndpoint(provider)') && cfg.includes('recommendedProviderTimeoutMs(provider)'), '正式调用须复用端点归一化并采用负载超时下限');
      for (const stage of ["'first_byte'", "'chunk_gap'", "'overall'"]) assert(transport.includes(`diag.timeoutStage = ${stage}`), `缺超时阶段 ${stage}`);
      assert(protocol.includes("headers['x-api-key']") && protocol.includes("headers['anthropic-version']"), 'Anthropic native auth must use the shared provider protocol adapter');
      assert(protocol.includes("message.role === 'system'") && protocol.includes('body.system = system'), 'Anthropic system messages must be separated from messages');
      assert(transport.includes("parsed.type === 'content_block_delta'") && transport.includes("delta?.type === 'text_delta'"), 'Anthropic SSE text_delta must be parsed');
      assert((external.match(/buildProviderRequestBody\(this\.config/g) || []).length === 4, 'main, correction, diagnosis and tool-round calls must share the provider body adapter');
      assert(!/headers\['Authorization'\]\s*=\s*`Bearer/.test(external), 'formal calls must not bypass provider-specific auth');
      assert(settingsControl.includes("getSharedUiPreference('theme')") && settingsControl.includes("setSharedUiPreference('theme', value)"), '主题必须读写真实 userData 共享白名单');
      assert(runner.includes("COGNIPLANT_TEST_ML_SERVICE_URL = 'http://127.0.0.1:17766'"), '回归必须默认隔离已安装应用的常驻 ML 服务');
    });
  }

}

module.exports = { run: runPresentationSafetyRegression };
