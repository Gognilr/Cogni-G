/* V6.2 V8：运行/审计手册结构与链接门；测试闭环完成不冒充现场验收。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const docPath = path.join(root, 'docs/V6.2/RUNBOOK-图谱中心运行与审计手册v1.md');
const listPath = path.join(root, 'docs/V6.2/list.md');
const source = fs.readFileSync(docPath, 'utf8');
const listSource = fs.readFileSync(listPath, 'utf8');

const requiredHeadings = [
  '# V6.2 V8',
  '## 1. 阅读顺序与状态边界',
  '## 2. 语义词典',
  '## 3. 测点绑定与计量状态',
  '## 4. 局部机理与模型卡',
  '## 5. 上下文清单与四路编译',
  '## 6. 拒答与降级',
  '## 7. 影子运行与建议安全盾',
  '## 8. 故障恢复与模型回退',
  '## 9. 审计取证',
  '## 10. 现场交接与签字',
  '## 11. 收口检查',
];

function check(name, fn) {
  fn();
  console.log(`[TC62-DOCS-${name}] PASS`);
}

check('001-required-sections', () => {
  for (const heading of requiredHeadings) assert.ok(source.includes(heading), heading);
});

check('002-boundary-statements', () => {
  for (const phrase of [
    'fat_sat.fat',
    'fat_sat.sat',
    'FAT_NOT_PASSED',
    'SAT_NOT_PASSED',
    '不直接写 DCS/MES/PLC 设定值',
    'production_delivery` 固定为 `FORBIDDEN`',
    '`NO_FIELD_CONCLUSION`',
    'TEST_CLOSURE_COMPLETE',
    '隔离测试库',
    '项目负责人和工艺负责人独立签字',
    'H3 拓扑—时序 Challenger',
    '只允许离线/影子回放',
    '不得自动晋级',
    'test:v62-list-truth',
  ]) assert.ok(source.includes(phrase), phrase);
});

check('003-relative-links', () => {
  const links = [...source.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1]).filter(link => !/^[a-z]+:\/\//i.test(link) && !link.startsWith('#'));
  assert.ok(links.length >= 10, `links=${links.length}`);
  for (const link of links) {
    const target = path.resolve(path.dirname(docPath), link);
    assert.ok(fs.existsSync(target), `${link} -> ${target}`);
  }
});

check('004-status-source-test-closure', () => {
  for (const taskId of ['O6', 'O7', 'V7', 'V8']) assert.match(listSource, new RegExp(`\\| ${taskId} \\| ✅ \\|`));
  assert.ok(listSource.includes('TEST_CLOSURE_COMPLETE'));
  assert.ok(listSource.includes('不等同真实现场验收'));
});

check('005-no-release-claim', () => {
  assert.ok(/不构成发布批准/.test(source));
  assert.ok(/不等同于产品发布门/.test(source));
  assert.ok(/禁止产品收益声明/.test(source));
});

check('006-i1-null-process-resolution', () => {
  assert.ok(listSource.includes('UNASSIGNED_PROCESS_NODES_EXCLUDED'));
  assert.ok(!listSource.includes('第 4 项仍存'));
  assert.match(listSource, /\| 4 \|[^\r\n]*\| ✅/);
});

console.log('V6.2 V8 docs: 6/6 passed');
