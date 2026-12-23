'use strict';

/** V6.3 Q1：V6.0 C2 证据抽屉领域。 */
async function run({
  R, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SC2 · V6.0 C2 证据抽屉（统一血缘抽屉组件 + 三处接入 + 纯函数装配单测）');
  {
    const evDrawerPath = path.join(R, 'src/renderer/pages/evidence-drawer.js');
    const evDrawerExists = fs.existsSync(evDrawerPath);
    if (!evDrawerExists) {
      for (let _i = 0; _i < 10; _i++) skip('SC2 依赖缺失（evidence-drawer.js 不存在）');
    } else {
      const evSrc = fs.readFileSync(evDrawerPath, 'utf8');

      await t('SC2-1 组件文件挂载可复用 API：window.EvidenceDrawer.{open,renderBadge,buildEvidenceModel}', () => {
        assert(/window\.EvidenceDrawer\s*=\s*\{/.test(evSrc), '应挂载 window.EvidenceDrawer');
        assert(/open:\s*open/.test(evSrc), 'EvidenceDrawer 应暴露 open()');
        assert(/renderBadge:\s*renderBadge/.test(evSrc), 'EvidenceDrawer 应暴露 renderBadge()');
        assert(/buildEvidenceModel:\s*Model\.buildEvidenceModel/.test(evSrc), 'EvidenceDrawer 应暴露 buildEvidenceModel()');
      });

      await t('SC2-2 UMD 双端导出：Node 可 require 到纯装配函数模块', () => {
        const mod = require(evDrawerPath);
        assert(typeof mod.buildEvidenceModel === 'function', 'require 应得到 buildEvidenceModel 纯函数');
        assert(typeof mod.describeTransformation === 'function', 'require 应得到 describeTransformation 纯函数');
        assert(typeof mod.flattenParameters === 'function', 'require 应得到 flattenParameters 纯函数');
      });

      await t('SC2-3 index.html 已挂载脚本，且先于三个接入页面加载', () => {
        const idx = fs.readFileSync(path.join(R, 'src/renderer/index.html'), 'utf8');
        const appJs = fs.readFileSync(path.join(R, 'src/renderer/app.js'), 'utf8');
        const evIdx = idx.indexOf('pages/evidence-drawer.js');
        assert(evIdx >= 0, 'index.html 应引入 evidence-drawer.js');
        for (const page of ['page-task-data-editor.js', 'page-decision-center.js', 'page-economics-center.js']) {
          const pIdx = idx.indexOf('pages/' + page);
          const isLazyInApp = appJs.includes("'pages/" + page + "'");
          assert((pIdx >= 0 && evIdx < pIdx) || isLazyInApp, `evidence-drawer.js 必须先于 ${page} 加载`);
        }
      });

      await t('SC2-4 三处接入点经字段徽标模块调用 EvidenceDrawer.renderBadge', () => {
        const tde = fs.readFileSync(path.join(R, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
        const taskBadges = fs.readFileSync(path.join(R, 'src/renderer/pages/task-field-evidence-badges.js'), 'utf8');
        const dec = fs.readFileSync(path.join(R, 'src/renderer/pages/page-decision-center.js'), 'utf8');
        const econ = fs.readFileSync(path.join(R, 'src/renderer/pages/page-economics-center.js'), 'utf8');
        assert(/TaskFieldEvidenceBadges\.render/.test(tde), '任务数据编辑器应接入字段证据徽标模块');
        assert(/(?:EvidenceDrawer\.renderBadge|drawer\.renderBadge)/.test(taskBadges), '字段证据徽标模块应接入证据抽屉徽标');
        assert(/EvidenceDrawer\.renderBadge/.test(dec), '决策中心应接入证据徽标');
        assert(/EvidenceDrawer\.renderBadge/.test(econ), '经济推演页应接入证据徽标');
      });

      await t('SC2-5 CSP 红线：组件文件无内联事件处理器，交互走 gwAction 委托', () => {
        assert(!/\bon(click|change|input)\s*=/.test(evSrc), '不得出现内联事件处理器属性');
        assert(/gwAction\('evidence\.open'/.test(evSrc), '徽标点击应走 gwAction 委托');
        assert(/gwRegisterActions\(\{/.test(evSrc), '应通过 gwRegisterActions 注册 evidence.open handler');
      });

      await t('SC2-6 禁止裸 JSON 展示：变换参数走结构化行，不出现 JSON.stringify 上屏', () => {
        assert(!/[^/*]\bJSON\.stringify\(/.test(evSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
          '证据抽屉正文不得出现 JSON.stringify（血缘/变换须结构化行展示）');
      });

      await t('SC2-7 i18n：组件内 _t() 用到的中文 key 均已收录 en.js（未新增缺口）', () => {
        const en = fs.readFileSync(path.join(R, 'src/renderer/locales/en.js'), 'utf8');
        const keys = new Set();
        const re = /_t\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
        let m;
        while ((m = re.exec(evSrc)) !== null) keys.add(m[2]);
        assert(keys.size > 10, '应能从源码中提取到若干 _t() key（正则失配则本断言先失败提示）');
        for (const k of keys) {
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          // H13：en.js 后段（V6.8 起新增文案）统一用双引号键，旧断言只认单引号 → 对已收录的 key 假红。
          // 改为单/双引号键都认；仍是「key 必须真实存在于 en.js」的断言，缺失 key 照样红。
          assert(new RegExp("(?:'" + escaped + "'|\"" + escaped + "\")\\s*:").test(en), `en.js 缺失 key：${k}`);
        }
      });

      // ── 纯函数装配单测（buildEvidenceModel / describeTransformation / flattenParameters）──
      const evModel = require(evDrawerPath);

      await t('SC2-8 buildEvidenceModel：空 rows → empty=true，各分区均为空容器', () => {
        const model = evModel.buildEvidenceModel([], null, null);
        assertEq(model.empty, true, '无血缘行应判空');
        assertEq(model.roots.length, 0);
        assertEq(model.transformationSteps.length, 0);
        assertEq(model.consumers.length, 0);
      });

      await t('SC2-9 buildEvidenceModel：目标+溯源+前推合并组装，变换步骤带人语 from/to 标签', () => {
        const target = { id: 'v-target', entityType: 'task_process_metric_value', entityId: 'x1', fieldCode: 'SC2_T', timestamp: '2026-07-25T10:00:00.000Z' };
        const root = { id: 'v-root', entityType: 'task_process_metric_value', entityId: 'x0', fieldCode: 'SC2_R', timestamp: '2026-07-25T09:00:00.000Z' };
        const traceBack = {
          target, ancestors: [root], roots: [root],
          transformations: [{ id: 'tr-1', inputLineageId: 'v-root', outputLineageId: 'v-target', transformationType: 'unit_convert', formulaId: null, parameters: { from: 'K', to: 'C' }, performedBy: '测试', performedAt: '2026-07-25T09:30:00.000Z' }],
          depth: 1, truncated: false,
        };
        const traceForward = { target, descendants: [], transformations: [], consumers: [
          { id: 1, lineageId: 'v-target', consumerType: 'task', consumerId: 'task-1', purpose: null, createdAt: '2026-07-25T10:05:00.000Z' },
          { id: 2, lineageId: 'v-target', consumerType: 'task', consumerId: 'task-1', purpose: null, createdAt: '2026-07-25T10:05:00.000Z' },
        ], depth: 0, truncated: false };

        const model = evModel.buildEvidenceModel([root, target], traceBack, traceForward);
        assertEq(model.empty, false);
        assertEq(model.target.id, 'v-target');
        assertEq(model.roots.length, 1);
        assertEq(model.transformationSteps.length, 1, '应装配出 1 条变换步骤');
        assertEq(model.transformationSteps[0].transformationType, 'unit_convert');
        assert(model.transformationSteps[0].fromLabel.includes('SC2_R'), 'from 标签应可读出上游字段编码');
        assert(model.transformationSteps[0].toLabel.includes('SC2_T'), 'to 标签应可读出目标字段编码');
        assertEq(model.transformationSteps[0].parameterRows.length, 2, '参数应拆成结构化行而非裸 JSON');
        assertEq(model.consumers.length, 1, '同一消费方重复记录应去重');
      });

      await t('SC2-10 flattenParameters/describeTransformation 纯函数：拒绝裸 [object Object]', () => {
        const rows = evModel.flattenParameters({ a: 1, nested: { x: 1, y: 2 } });
        assertEq(rows.length, 2);
        const nestedRow = rows.find(r => r.key === 'nested');
        assert(nestedRow && !/\[object Object\]/.test(nestedRow.value), '嵌套对象须展开为 k=v 文本，不得裸 [object Object]');
      });
    }
  }

}

module.exports = { run };
