/**
 * V5.9 U13/U19：真实 Chromium HTML→PDF 回归。
 *
 * 这不是源码字符串检查：测试直接调用生产 renderReportPdf()，生成多页任务报告和
 * 保密合规报告。设置 KEEP_PDF_ARTIFACTS=1 时保留到 tmp/pdfs，供 pdfinfo、
 * pdftotext/pypdf 和 pdftoppm 做发布前的文本/视觉复核。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const keep = process.env.KEEP_PDF_ARTIFACTS === '1';
const outputDir = keep
  ? path.join(root, 'tmp', 'pdfs')
  : fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v59-pdf-'));

function pageObjectCount(pdf) {
  const text = pdf.toString('latin1');
  return (text.match(/\/Type\s*\/Page\b/g) || []).length;
}

function taskReportHtml() {
  const rows = Array.from({ length: 180 }, (_, index) => {
    const n = index + 1;
    const marker = n === 1 ? 'TASK_TABLE_FIRST_ROW' : (n === 180 ? 'TASK_TABLE_LAST_ROW' : `TASK_ROW_${n}`);
    return `<tr><td>${n}</td><td>${marker}</td><td>反应器顶部温度第 ${n} 次采样</td>` +
      `<td>${(410 + n / 10).toFixed(1)}</td><td>°C</td><td>用于验证长表格跨页时行内容不被裁断</td></tr>`;
  }).join('');
  return `<div class="report-toolbar"><button>不应进入 PDF 的导出工具栏</button></div>
    <div class="report-content-wrap">
      <h1>TASK_REPORT_BEGIN 工艺分析报告</h1>
      <h2>一、任务基本信息</h2><p>任务编码：V59-PDF-E2E</p>
      <h2>二、任务六层数据</h2>
      <div class="report-block"><div class="report-scroll"><table>
        <thead><tr><th>序号</th><th>验收标记</th><th>字段名称</th><th>实际值</th><th>单位</th><th>说明</th></tr></thead>
        <tbody>${rows}</tbody></table></div></div>
      <h2>三、模型与可追溯证据</h2><p>模型版本 model-v59-e2e</p>
      <h2>四、AI 推荐建议</h2><div class="rec-card">建议保持反应器顶部温度在安全窗口内。</div>
      <h2>五、执行反馈记录</h2><p>反馈记录已完整归档。</p>
      <p>TASK_REPORT_END 本报告由工智策系统自动生成</p>
    </div>`;
}

function complianceStats() {
  const byProviderType = {};
  const byOp = {};
  for (let i = 1; i <= 90; i++) {
    byProviderType[`provider_${String(i).padStart(3, '0')}${i === 90 ? '_COMPLIANCE_PROVIDER_LAST' : ''}`] = i;
    byOp[`CAPABILITY_OPERATION_${String(i).padStart(3, '0')}${i === 90 ? '_COMPLIANCE_OPERATION_LAST' : ''}`] = i * 2;
  }
  return {
    period: { from: '2026-01-01T00:00:00', to: '2026-12-31T23:59:59' },
    outbound: { total: 4095, desensApplied: 4090, desensRate: 4090 / 4095, cBlockedFields: 315, byProviderType },
    restore: { operations: 88, fields: 27 },
    highRiskOps: { total: 8190, byOp },
    canary: { mechanism: 'active', seedCount: 120, detections: null },
  };
}

async function renderCase(name, html, renderer, options) {
  const rendered = await renderer(html, options);
  assert(Buffer.isBuffer(rendered.pdfData), `${name}: printToPDF 必须返回 Buffer`);
  assert(rendered.pdfData.subarray(0, 5).toString('ascii') === '%PDF-', `${name}: 输出必须是 PDF`);
  assert(rendered.pdfData.length > 20_000, `${name}: PDF 体积异常，疑似空白或内容缺失`);
  const pages = pageObjectCount(rendered.pdfData);
  assert(pages >= 3, `${name}: 长报告应生成至少 3 页，实际 ${pages} 页`);
  const filePath = path.join(outputDir, `${name}.pdf`);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(filePath, rendered.pdfData);
  console.log(`  ✓ ${name}: ${pages} 页 / ${rendered.pdfData.length} bytes / ${filePath}`);
  return { filePath, pages };
}

app.whenReady().then(async () => {
  let exitCode = 0;
  // 生产运行时始终有主窗口；测试也保留一个窗口，避免两次隐藏导出之间触发
  // window-all-closed 生命周期，造成第二个 loadFile 被应用退出流程中断。
  const keepAliveWindow = new BrowserWindow({ show: false });
  try {
    const { renderReportPdf } = require(path.join(root, 'dist', 'main', 'ipc', 'system'));
    const { complianceReportService } = require(path.join(root, 'dist', 'services', 'compliance-report-service'));
    const zhWords = { brand: '工智策', report: '智能分析报告', confidential: '本地保密', generated: '生成于', page: '第' };
    await renderCase('v59-task-report-long', taskReportHtml(), renderReportPdf, {
      safeName: 'V59-PDF-E2E', locale: 'zh', words: zhWords,
    });
    const complianceHtml = complianceReportService.buildReportHtml(complianceStats(), 'zh')
      .replace('</body>', '<p>COMPLIANCE_REPORT_END 合规报告结束</p></body>');
    await renderCase('v59-compliance-report-long', complianceHtml, renderReportPdf, {
      safeName: 'V59-COMPLIANCE-E2E', locale: 'zh', words: zhWords,
    });
    console.log('V5.9 PDF 真实渲染回归：2/2 通过');
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    exitCode = 1;
  } finally {
    if (!keepAliveWindow.isDestroyed()) keepAliveWindow.destroy();
    if (!keep) fs.rmSync(outputDir, { recursive: true, force: true });
    app.exit(exitCode);
  }
});
