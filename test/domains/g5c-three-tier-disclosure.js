'use strict';

/** V6.3 Q1：V6.0 G5c 三层披露组件领域。 */
async function run({
  R, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SG5C · V6.0 G5c 三层披露组件（L1结论/L2六格证据卡/L3抽屉，规则#16 + 决策中心样板接入）');
  {
    const ttdPath = path.join(R, 'src/renderer/pages/three-tier-disclosure.js');
    const ttdExists = fs.existsSync(ttdPath);
    if (!ttdExists) {
      for (let _i = 0; _i < 13; _i++) skip('SG5C 依赖缺失（three-tier-disclosure.js 不存在）');
    } else {
      const ttdSrc = fs.readFileSync(ttdPath, 'utf8');
      const ttdModel = require(ttdPath);

      await t('SG5C-1 组件文件挂载可复用 API：window.ThreeTierDisclosure.{buildDisclosureModel,render,CELL_KEYS,CELL_LABELS}', () => {
        assert(/window\.ThreeTierDisclosure\s*=\s*\{/.test(ttdSrc), '应挂载 window.ThreeTierDisclosure');
        assert(/buildDisclosureModel:\s*Model\.buildDisclosureModel/.test(ttdSrc), '应暴露 buildDisclosureModel()');
        assert(/render:\s*render/.test(ttdSrc), '应暴露 render()');
        assert(/CELL_KEYS:\s*Model\.CELL_KEYS/.test(ttdSrc), '应暴露 CELL_KEYS');
      });

      await t('SG5C-2 UMD 双端导出：Node 可 require 到纯装配函数模块', () => {
        assert(typeof ttdModel.buildDisclosureModel === 'function', 'require 应得到 buildDisclosureModel 纯函数');
        assert(typeof ttdModel.buildCell === 'function', 'require 应得到 buildCell 纯函数');
        assert(Array.isArray(ttdModel.CELL_KEYS), 'require 应得到 CELL_KEYS 数组');
      });

      await t('SG5C-3 六格恒为六且语义键固定（规则 #16 钦定：数据等级/模型资格/OOD/规则/区间/风险）', () => {
        assertEq(ttdModel.CELL_KEYS.length, 6, '六格数量不得改动');
        assertEq(
          ttdModel.CELL_KEYS.join(','),
          'dataGrade,modelQualification,ood,rules,interval,risk',
          '六格语义键与顺序不得改动'
        );
        const model = ttdModel.buildDisclosureModel({ modelQualification: '高', risk: '存在超压风险' });
        assertEq(model.cells.length, 6, 'buildDisclosureModel 无论输入残缺与否，恒返回六格');
        assertEq(model.cells.map((c) => c.key).join(','), ttdModel.CELL_KEYS.join(','), '返回格顺序须与 CELL_KEYS 一致');
      });

      await t('SG5C-4 缺数据显式"未知"不留空：全空输入 → 六格 tone 均为 unknown、value 为 null（渲染层再画"未知"文案）', () => {
        const model = ttdModel.buildDisclosureModel({});
        assert(model.cells.every((c) => c.tone === 'unknown' && c.value === null), '无输入时六格应全部标 unknown，且不得预填假值');
        assertEq(model.conclusion, null, '无 conclusion 输入时应为 null（渲染层回退提示语，不留空白）');
        // 渲染层必须显式处理 value==null 的情况，画出"未知"占位（静态断言，防止漏渲染留空白格）
        assert(/_t\(['"]未知['"]\)/.test(ttdSrc), '渲染层必须对缺失格显式画出"未知"文案');
        assert(/_t\(['"]不适用['"]\)/.test(ttdSrc), '渲染层必须支持"不适用"文案（notApplicable 分支）');
      });

      await t('SG5C-5 buildDisclosureModel 装配语义：字符串/数字简写、notApplicable、非法 tone 回退', () => {
        const m1 = ttdModel.buildDisclosureModel({ dataGrade: 'A' });
        assertEq(m1.cells[0].value, 'A');
        assertEq(m1.cells[0].tone, 'muted', '字符串简写默认 tone=muted');

        const m2 = ttdModel.buildDisclosureModel({ ood: { notApplicable: true } });
        assert(m2.cells[2].notApplicable === true && m2.cells[2].value === null, 'notApplicable 格 value 应为 null（渲染层画"不适用"）');

        const m3 = ttdModel.buildDisclosureModel({ rules: { value: '硬违规', tone: 'not-a-real-tone' } });
        assertEq(m3.cells[3].tone, 'muted', '非法 tone 应静默回退 muted（有值时），不得抛异常或误判 unknown');

        const m4 = ttdModel.buildDisclosureModel({ evidence: { entityType: 'task_field', entityId: 't1::fc1', fieldCode: 'fc1' } });
        assert(m4.evidence && m4.evidence.entityType === 'task_field' && m4.evidence.entityId === 't1::fc1', 'evidence 三要素齐全时应生成可点击锚点');

        const m5 = ttdModel.buildDisclosureModel({ evidence: { entityType: 'task_field' } });
        assertEq(m5.evidence, null, 'entityId 缺失时不得伪造证据锚点');
      });

      await t('SG5C-6 L3 一律走 EvidenceDrawer，不自建抽屉（静态断言）', () => {
        // 断言只针对可执行代码：先剥注释（组件文件头注释会正当地提到 EvidenceDrawer.open 作为设计说明）
        const ttdCode = ttdSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        assert(/gwAction\('evidence\.open'/.test(ttdCode), 'L3 触发点应复用 evidence.open 委托动作');
        assert(!/window\.gwDrawer\(/.test(ttdCode), '不得在本组件内自建抽屉（gwDrawer 调用应留在 evidence-drawer.js）');
        assert(!/EvidenceDrawer\.open\(/.test(ttdCode), '不得直接调用 EvidenceDrawer.open（应走 gwAction 委托，避免绕过用户点击）');
      });

      await t('SG5C-7 默认展示 L1+L2，L3 只是一次点击可达的入口（不自动展开/不自动调用）', () => {
        assert(/render\(model, opts\)/.test(ttdSrc) || /function render\(/.test(ttdSrc), '应存在 render() 装配函数');
        assert(!/setTimeout\(/.test(ttdSrc) && !/DOMContentLoaded/.test(ttdSrc), 'render 不得含自动触发逻辑');
        assert(/证据链暂未接入/.test(ttdSrc), '无证据锚点时应显式说明而非假装可点击');
      });

      await t('SG5C-8 CSP 红线：组件文件无内联事件处理器', () => {
        assert(!/\bon(click|change|input)\s*=/.test(ttdSrc), '不得出现内联事件处理器属性');
      });

      await t('SG5C-9 index.html 已挂载脚本，且先于决策中心加载，晚于证据抽屉加载', () => {
        const idx = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');
        const evIdx = idx.indexOf('pages/evidence-drawer.js');
        const ttdIdx = idx.indexOf('pages/three-tier-disclosure.js');
        const decIdx = idx.indexOf('pages/page-decision-center.js');
        assert(ttdIdx >= 0, 'index.html 应引入 three-tier-disclosure.js');
        assert(evIdx >= 0 && evIdx < ttdIdx, 'three-tier-disclosure.js 必须晚于 evidence-drawer.js 加载');
        assert(ttdIdx < decIdx, 'three-tier-disclosure.js 必须先于 page-decision-center.js 加载');
      });

      await t('SG5C-10 决策中心接入点存在：建议卡内嵌三层披露样板', () => {
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        assert(/window\.ThreeTierDisclosure/.test(dec), '决策中心应引用 window.ThreeTierDisclosure');
        assert(/ThreeTierDisclosure\.buildDisclosureModel\(/.test(dec), '决策中心应调用 buildDisclosureModel 装配六格');
        assert(/ThreeTierDisclosure\.render\(/.test(dec), '决策中心应调用 render() 生成披露卡');
        const usageIdx = dec.indexOf('_disclosureBlock +');
        assert(usageIdx > 0, '披露块应在建议卡模板拼接中被实际引用（而非只声明未使用）');
        // 意图：披露块必须落在建议卡头部之后的同一段模板拼接里（默认可见，非藏在抽屉里）。
        // 用「最近一个卡头」定位而非固定字符窗口，避免模板行数变化导致假失败。
        const headerIdx = dec.lastIndexOf('five-part-header', usageIdx);
        assert(headerIdx > 0 && usageIdx - headerIdx < 2000, '披露块应插入建议卡头部之后（默认可见，非藏在抽屉里）');
        assert(!/gwDrawer\([^)]*_disclosureBlock/.test(dec), '披露块不得只在抽屉内渲染');
      });

      await t('SG5C-11 i18n：组件内 _t() 用到的中文 key 均已收录 en.js（未新增缺口）', () => {
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const keys = new Set();
        const re = /_t\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
        let m;
        while ((m = re.exec(ttdSrc)) !== null) keys.add(m[2]);
        assert(keys.size > 5, '应能从源码中提取到若干 _t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          assert(new RegExp("'" + escaped + "':").test(en), `en.js 缺失 key：${k}`);
        }
      });

      await t('SG5C-12 决策中心新增的 G5c 中文 key 也均已收录 en.js', () => {
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const seg = dec.slice(dec.indexOf('V6.0 G5c'), dec.indexOf('G9 知识引用脚注'));
        const keys = new Set();
        const re = /\bt\(\s*(['"])((?:\\.|(?!\1).)*?)\1\s*\)/g;
        let m;
        while ((m = re.exec(seg)) !== null) keys.add(m[2]);
        assert(keys.size > 0, '应能从 G5c 接入片段提取到若干 t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          assert(new RegExp("['\"]" + escaped + "['\"]:").test(en), `en.js 缺失 key：${k}`);
        }
      });

      await t('SG5C-13 禁止裸 JSON 展示：装配/渲染均不出现 JSON.stringify 上屏', () => {
        assert(!/[^/*]\bJSON\.stringify\(/.test(ttdSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
          '三层披露组件正文不得出现 JSON.stringify（六格须结构化展示）');
      });

      await t('SG5C-14 B1-6 前后端状态表同源一致性与 NO_LIMIT_DEFINED 安全红线', () => {
        const humanLabels = require(path.join(R, 'src/renderer/human-labels.js'));
        const sharedStatus = require(path.join(R, 'dist/shared/status-labels'));
        const domains = Object.keys(sharedStatus.STATUS_ENUM_LABELS);
        assertGt(domains.length, 8, '共用状态表应覆盖全部决策与报告枚举域');
        for (const domain of domains) {
          const table = sharedStatus.STATUS_ENUM_LABELS[domain];
          for (const [code, pair] of Object.entries(table)) {
            assertEq(
              humanLabels.enumLabel(domain, code),
              pair.zh,
              `前后端状态表不一致：${domain}.${code}`
            );
            assertEq(
              sharedStatus.translateStatusEnum(domain, code, 'zh'),
              pair.zh,
              `后端中文转译不一致：${domain}.${code}`
            );
            assertEq(
              sharedStatus.translateStatusEnum(domain, code, 'en'),
              pair.en,
              `后端英文转译不一致：${domain}.${code}`
            );
          }
        }
        assertEq(humanLabels.audit('TASK_STATUS_CHANGED'), '任务状态变更', '前端 AUDIT 应登记 TASK_STATUS_CHANGED');
        assertEq(sharedStatus.translateAuditAction('TASK_STATUS_CHANGED', 'zh'), '任务状态变更', '后端审计转译应支持 TASK_STATUS_CHANGED');

        // 红线硬约束：NO_LIMIT_DEFINED 必须明确译为「未配置安全限值」，严禁译为误导性的“安全”或“安全通过”
        const noLimitZh = humanLabels.enumLabel('safetyStatus', 'NO_LIMIT_DEFINED');
        assertEq(noLimitZh, '未配置安全限值', 'NO_LIMIT_DEFINED 必须译为「未配置安全限值」');
        assert(!/^安全$|安全通过|安全合规|安全正常/.test(noLimitZh), 'NO_LIMIT_DEFINED 严禁译为误导性“安全/安全通过”');
      });

      await t('SG5C-15 B1-6 决策页 L2 六格证据卡运行期转译：不裸露英文内部码且原码保留于 L3', () => {
        const vm = require('vm');
        const humanLabelsSrc = fs.readFileSync(path.join(R, 'src/renderer/human-labels.js'), 'utf8');
        const decSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        const sandbox = {
          window: {},
          t: (s) => s,
          escapeHtml: (s) => String(s == null ? '' : s),
          icon: () => '',
          gwAction: () => '',
          gwRegisterActions: () => {},
          console,
          Math,
          Date,
          JSON,
          Set,
          Map,
          Array,
          Object,
          String,
          Number,
          RegExp,
          Error,
        };
        sandbox.window = sandbox;
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(humanLabelsSrc, sandbox);
        vm.runInContext(ttdSrc, sandbox);
        // 提取并运行决策页中 _n2Tone / _n2ModelStatusLabel / _n2EnumLabel / _buildN2Disclosure 完整定义
        const n2Start = decSrc.indexOf('function _n2Tone(');
        const n2End = decSrc.indexOf('window._buildN2Disclosure = _buildN2Disclosure;');
        assert(n2Start > 0 && n2End > n2Start, '应能定位决策页 N2 披露装配实现');
        vm.runInContext(decSrc.slice(n2Start, n2End + 'window._buildN2Disclosure = _buildN2Disclosure;'.length), sandbox);

        const buildN2 = sandbox.window._buildN2Disclosure;
        assert(typeof buildN2 === 'function', '应暴露 _buildN2Disclosure');

        const cases = [
          {
            label: '全绿域内+佐证+限值内',
            gate: {
              status: 'QUALIFIED', scope: 'RECOMMENDATION', recommendation_id: 101,
              reasons: [], conditions: [], experimental: [],
              data: { task_id: 7, grade: 'A' },
              model: { status: 'QUALIFIED' },
              ood: { status: 'IN_DOMAIN' },
              rules: { status: 'corroborated' },
              safety: { status: 'WITHIN' },
              mv: { status: 'MV_ACTIONABLE', target_field_code: 'TEMP_01' },
              economic: { status: 'ACTUAL_COMPLETE' },
            },
            expectRisk: '安全限值内',
            expectRiskTone: 'success',
          },
          {
            label: '边界+幅度存疑+未配置安全限值',
            gate: {
              status: 'CONDITIONAL', scope: 'RECOMMENDATION', recommendation_id: 102,
              reasons: [], conditions: ['SAFETY_LIMIT_UNDEFINED'], experimental: [],
              data: { task_id: 7, grade: 'B' },
              model: { status: 'NOT_USED' },
              ood: { status: 'NEAR_BOUNDARY' },
              rules: { status: 'magnitude_doubt' },
              safety: { status: 'NO_LIMIT_DEFINED' },
              mv: { status: 'MV_ACTIONABLE', target_field_code: 'TEMP_01' },
              economic: { status: 'DECLARED_MISSING' },
            },
            expectRisk: '未配置安全限值',
            expectRiskTone: 'warning',
          },
          {
            label: '域外+冲突+超限阻断',
            gate: {
              status: 'BLOCKED', scope: 'RECOMMENDATION', recommendation_id: 103,
              reasons: [{ code: 'OOD_OUT' }, { code: 'SAFETY_EXCEEDED' }],
              conditions: [], experimental: [],
              data: { task_id: 7, grade: 'D' },
              model: { status: 'DEVELOPMENT' },
              ood: { status: 'OUT_OF_DOMAIN' },
              rules: { status: 'contradicted' },
              safety: { status: 'EXCEEDED' },
              mv: { status: 'MV_ACTIONABLE', target_field_code: 'TEMP_01' },
              economic: { status: 'ESTIMATED' },
            },
            expectRisk: '超出安全限值',
            expectRiskTone: 'danger',
          },
        ];

        const forbiddenL2Codes = [
          'IN_DOMAIN', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN',
          'corroborated', 'magnitude_doubt', 'contradicted', 'unverifiable',
          'WITHIN', 'EXCEEDED', 'NO_LIMIT_DEFINED',
          'QUALIFIED', 'VALIDATED', 'DEVELOPMENT', 'NOT_USED',
        ];

        for (const item of cases) {
          const rec = { id: item.gate.recommendation_id, task_id: 7, action_target_code: 'TEMP_01', suggested_range_min: 10, suggested_range_max: 20 };
          const model = buildN2({ id: 'snap-' + item.gate.recommendation_id, batch: false, gate: item.gate }, rec, 7);
          assertNotNull(model, item.label + '：应返回披露模型');
          const html = sandbox.window.ThreeTierDisclosure.render(model);
          const l2Text = model.cells.map((c) => String(c.value || '')).join(' | ');
          for (const rawCode of forbiddenL2Codes) {
            assert(!l2Text.includes(rawCode), `${item.label}：L2 六格不得裸露内部码 ${rawCode}，实际为 ${l2Text}`);
            assert(!html.includes(rawCode), `${item.label}：渲染后的 L1/L2 HTML 不得裸露内部码 ${rawCode}`);
          }
          const riskCell = model.cells.find((c) => c.key === 'risk');
          assertEq(riskCell.value, item.expectRisk, `${item.label}：风险格译文不符`);
          assertEq(riskCell.tone, item.expectRiskTone, `${item.label}：风险格 tone 不符`);
          // 原始内部码完整保留在 L3 技术详情字段中
          assertEq(model.technicalEvidence.dims.ood, item.gate.ood.status, 'L3 technicalEvidence 应保留原始 ood 内部码');
          assertEq(model.technicalEvidence.dims.ruleVerdict, item.gate.rules.status, 'L3 technicalEvidence 应保留原始 ruleVerdict 内部码');
          assertEq(model.technicalEvidence.dims.safety, item.gate.safety.status, 'L3 technicalEvidence 应保留原始 safety 内部码');
        }
      });
    }
  }

}

module.exports = { run };

