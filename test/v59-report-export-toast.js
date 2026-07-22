const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const system = read('src/main/ipc/system.ts');
const task = read('src/renderer/pages/page-task-center.js');
const compliance = read('src/renderer/pages/audit-compliance.js');
const app = read('src/renderer/app.js');
const css = read('src/renderer/styles.css');

const marginMatch = system.match(/margins:\s*\{\s*top:\s*([\d.]+),\s*bottom:\s*([\d.]+),\s*left:\s*([\d.]+),\s*right:\s*([\d.]+)\s*\}/);
assert(marginMatch, '通用 PDF 导出必须声明四边边距');
marginMatch.slice(1).forEach((value) => {
  assert(Number(value) > 0 && Number(value) < 1.5, 'printToPDF 英寸边距必须处于合理范围');
});
assert(/let reportWindow: BrowserWindow \| null = null/.test(system), 'BrowserWindow 必须在 try 外持有');
assert(/finally\s*\{[\s\S]*reportWindow[\s\S]*\.destroy\(\)/.test(system), 'PDF 成功/失败路径必须统一销毁隐藏窗口');

['二、任务六层数据', '三、模型与可追溯证据', 'ML 预测结果', '脱敏隐私度量（k-匿名性）', '分析快照版本', '关键审计摘要'].forEach((text) => {
  assert(task.includes(text), `任务报告缺少章节：${text}`);
});
assert(task.includes('thead{display:table-header-group;}'), '打印表格必须支持跨页重复表头');
assert(task.includes('break-inside:avoid'), '报告卡片/表格行必须防止跨页截断');
assert(!task.includes('@page{size:A4;margin:0;}'), '打印 CSS 不得覆盖主进程为页眉页脚预留的边距');
assert((task.match(/t\('已取消导出'\)/g) || []).length >= 2, 'PDF/Word 取消保存必须有可见反馈');

assert(css.includes('z-index: 2147483647'), 'Toast 必须位于普通报告覆盖层之上');
assert(css.includes('top: max(18px, env(safe-area-inset-top))'), 'Toast 必须使用顶部安全区');
assert(!/\.toast-container\s*\{/.test(css), '旧 Toast 容器样式必须移除');
assert(app.includes("close.className = 'gw-toast-close'"), 'Toast 必须可手动关闭');

assert(compliance.includes('complianceExportPdfBtn') && compliance.includes('complianceExportDocBtn'), '合规报告导出按钮必须有独立忙碌态');
assert(compliance.includes('out && out.canceled'), '合规报告取消保存不得误报成功');
assert(/try\s*\{[\s\S]*complianceReportHtml[\s\S]*finally\s*\{/.test(compliance), '合规报告导出必须恢复按钮状态');

console.log('V5.9 U13/U16/U17/U19 report export and toast regression passed');
