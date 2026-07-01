'use strict';
const fs = require('fs');
const results = [];

function patch(file, desc, from, to) {
  const fp = 'src/renderer/pages/' + file;
  let src = fs.readFileSync(fp, 'utf8');
  if (src.includes(from.slice(0, 40))) {
    src = src.replace(from, to);
    fs.writeFileSync(fp, src);
    results.push('✓ ' + desc);
  } else {
    results.push('- skip (already done or not found): ' + desc);
  }
}

function prepend(file, desc, marker, code) {
  const fp = 'src/renderer/pages/' + file;
  let src = fs.readFileSync(fp, 'utf8');
  if (!src.includes(code.slice(0, 20))) {
    src = src.replace(marker, code + '\n' + marker);
    fs.writeFileSync(fp, src);
    results.push('✓ ' + desc);
  } else {
    results.push('- skip: ' + desc);
  }
}

// ============================================================
// 1. audit-center: 物理极值管理分页
// ============================================================
prepend('page-audit-center.js', '物理极值 page vars',
  '// ── DR-2：物理极值管理（industrial_limits）',
  'var _ilPage = 1, _ilPageSize = 20;');

patch('page-audit-center.js', '物理极值 paginate array',
  '    var rows = limits.map(function(row) {',
  '    var ilTotal = limits.length;\n' +
  '    var ilTotalPages = Math.max(1, Math.ceil(ilTotal / _ilPageSize));\n' +
  '    if (_ilPage > ilTotalPages) _ilPage = 1;\n' +
  '    var ilPaged = limits.slice((_ilPage - 1) * _ilPageSize, _ilPage * _ilPageSize);\n' +
  '    var rows = ilPaged.map(function(row) {');

patch('page-audit-center.js', '物理极值 pagination UI',
  "'</table>' +\n    '<p style=\"font-size:11px;color:var(--text-muted);margin-top:8px\">mean_v",
  "'</table>' +\n" +
  "    (ilTotal > _ilPageSize ?\n" +
  "      '<div style=\"display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:12px\">' +\n" +
  "      '<span style=\"color:var(--text-muted)\">第 ' + _ilPage + ' / ' + ilTotalPages + ' 页，共 ' + ilTotal + ' 条</span>' +\n" +
  "      (_ilPage > 1 ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_ilPage--;_loadIndustrialLimitsTable()\">上一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>上一页</button>') +\n" +
  "      (_ilPage < ilTotalPages ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_ilPage++;_loadIndustrialLimitsTable()\">下一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>下一页</button>') +\n" +
  "      '</div>' : '') +\n" +
  "    '<p style=\"font-size:11px;color:var(--text-muted);margin-top:8px\">mean_v");

// ============================================================
// 2. audit-center: 策略模板分页
// ============================================================
prepend('page-audit-center.js', '策略模板 page vars',
  'function renderStrategyTemplatesList(',
  'var _stPage = 1, _stPageSize = 8;');

patch('page-audit-center.js', '策略模板 paginate array',
  '  templates.forEach(function(t) {\n    var isActive = (t.id === activeTemplateId);',
  '  var stTotal = templates.length;\n' +
  '  var stTotalPages = Math.max(1, Math.ceil(stTotal / _stPageSize));\n' +
  '  if (_stPage > stTotalPages) _stPage = 1;\n' +
  '  var stPaged = templates.slice((_stPage - 1) * _stPageSize, _stPage * _stPageSize);\n' +
  '  stPaged.forEach(function(t) {\n    var isActive = (t.id === activeTemplateId);');

patch('page-audit-center.js', '策略模板 pagination UI',
  '  return html;\n}\n\nwindow.activateStrategyTemplate',
  '  if (stTotal > _stPageSize) {\n' +
  '    html += \'<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:12px">\' +\n' +
  "      '<span style=\"color:var(--text-muted)\">第 ' + _stPage + ' / ' + stTotalPages + ' 页，共 ' + stTotal + ' 套模板</span>' +\n" +
  "      (_stPage > 1 ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_stPage--;renderAuditCenter()\">上一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>上一页</button>') +\n" +
  "      (_stPage < stTotalPages ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_stPage++;renderAuditCenter()\">下一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>下一页</button>') +\n" +
  "      '</div>';\n" +
  '  }\n' +
  '  return html;\n' +
  '}\n\nwindow.activateStrategyTemplate');

// ============================================================
// 3. backup: 备份历史分页
// ============================================================
prepend('page-backup.js', '备份历史 page vars',
  'async function loadBackupHistory()',
  'var _backupHistPage = 1, _backupHistPageSize = 20;');

patch('page-backup.js', '备份历史 paginate array',
  "    var html = '<table class=\"data-table\"><thead><tr><th>操作类型</th><th>备份文件</th><th>操作人</th><th>时间</th></tr></thead><tbody>';\n    records.forEach(function(r) {",
  '    var bhTotal = records.length;\n' +
  '    var bhTotalPages = Math.max(1, Math.ceil(bhTotal / _backupHistPageSize));\n' +
  '    if (_backupHistPage > bhTotalPages) _backupHistPage = 1;\n' +
  '    var bhPaged = records.slice((_backupHistPage - 1) * _backupHistPageSize, _backupHistPage * _backupHistPageSize);\n' +
  "    var html = '<table class=\"data-table\"><thead><tr><th>操作类型</th><th>备份文件</th><th>操作人</th><th>时间</th></tr></thead><tbody>';\n    bhPaged.forEach(function(r) {");

patch('page-backup.js', '备份历史 pagination UI',
  "    html += '</tbody></table>';\n    el.innerHTML = html;\n  } catch (e) {\n    el.innerHTML = '<div class=\"empty-state\" style=\"color:var(--text-muted);padding:20px\"><p>暂无备份记录</p></div>'",
  "    html += '</tbody></table>';\n" +
  "    if (bhTotal > _backupHistPageSize) {\n" +
  "      html += '<div style=\"display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:12px\">' +\n" +
  "        '<span style=\"color:var(--text-muted)\">第 ' + _backupHistPage + ' / ' + bhTotalPages + ' 页，共 ' + bhTotal + ' 条</span>' +\n" +
  "        (_backupHistPage > 1 ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_backupHistPage--;loadBackupHistory()\">上一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>上一页</button>') +\n" +
  "        (_backupHistPage < bhTotalPages ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_backupHistPage++;loadBackupHistory()\">下一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>下一页</button>') +\n" +
  "        '</div>';\n" +
  "    }\n" +
  "    el.innerHTML = html;\n  } catch (e) {\n    el.innerHTML = '<div class=\"empty-state\" style=\"color:var(--text-muted);padding:20px\"><p>暂无备份记录</p></div>'");

// ============================================================
// 4. ml-monitor: 训练版本历史分页
// ============================================================
prepend('page-ml-monitor.js', 'ML版本 page vars',
  '// ── 训练版本历史 ──────────────────────────────────────────────────────────────',
  'var _mlVersionPage = 1, _mlVersionPageSize = 10;');

patch('page-ml-monitor.js', 'ML版本 paginate array',
  "    var html = '<table class=\"data-table\"><thead><tr><th>#</th><th>训练时间</th><th>数据来源</th><th>样本数</th><th>目标数</th><th>avg CV-R²</th></tr></thead><tbody>';\n    versions.slice().reverse().forEach(function(v) {",
  '    var vAll = versions.slice().reverse();\n' +
  '    var vTotal = vAll.length;\n' +
  '    var vTotalPages = Math.max(1, Math.ceil(vTotal / _mlVersionPageSize));\n' +
  '    if (_mlVersionPage > vTotalPages) _mlVersionPage = 1;\n' +
  '    var vPaged = vAll.slice((_mlVersionPage - 1) * _mlVersionPageSize, _mlVersionPage * _mlVersionPageSize);\n' +
  "    var html = '<table class=\"data-table\"><thead><tr><th>#</th><th>训练时间</th><th>数据来源</th><th>样本数</th><th>目标数</th><th>avg CV-R²</th></tr></thead><tbody>';\n    vPaged.forEach(function(v) {");

patch('page-ml-monitor.js', 'ML版本 pagination UI',
  "    html += '</tbody></table>';\n    el.innerHTML = html;\n  } catch (e) {\n    el.innerHTML = '<div class=\"empty-state\" style=\"padding:16px;color:var(--text-secondary)\"><p>ML 服务不可达，请确认已启动</p></div>';\n  }\n};",
  "    html += '</tbody></table>';\n" +
  "    if (vTotal > _mlVersionPageSize) {\n" +
  "      html += '<div style=\"display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:12px\">' +\n" +
  "        '<span style=\"color:var(--text-muted)\">第 ' + _mlVersionPage + ' / ' + vTotalPages + ' 页，共 ' + vTotal + ' 条</span>' +\n" +
  "        (_mlVersionPage > 1 ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_mlVersionPage--;mlRefreshVersions()\">上一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>上一页</button>') +\n" +
  "        (_mlVersionPage < vTotalPages ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_mlVersionPage++;mlRefreshVersions()\">下一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>下一页</button>') +\n" +
  "        '</div>';\n" +
  "    }\n" +
  "    el.innerHTML = html;\n  } catch (e) {\n    el.innerHTML = '<div class=\"empty-state\" style=\"padding:16px;color:var(--text-secondary)\"><p>ML 服务不可达，请确认已启动</p></div>';\n  }\n};");

// ============================================================
// 5. prompt-center: 提示词版本列表分页
// ============================================================
prepend('page-prompt-center.js', '提示词版本 page vars',
  'function renderPromptTemplateDetail() {',
  'var _promptVersionPage = 1, _promptVersionPageSize = 12;');

patch('page-prompt-center.js', '提示词版本 paginate array',
  '  var versions = promptCenterState.versions;\n  if (versions.length === 0) {\n    html += \'<div class="empty-state" style="padding:20px"><p>暂无版本</p></div>\';\n  } else {\n    versions.forEach(function(v) {',
  '  var versions = promptCenterState.versions;\n' +
  '  if (versions.length === 0) {\n' +
  '    html += \'<div class="empty-state" style="padding:20px"><p>暂无版本</p></div>\';\n' +
  '  } else {\n' +
  '    var pvTotal = versions.length;\n' +
  '    var pvTotalPages = Math.max(1, Math.ceil(pvTotal / _promptVersionPageSize));\n' +
  '    if (_promptVersionPage > pvTotalPages) _promptVersionPage = 1;\n' +
  '    var pvPaged = versions.slice((_promptVersionPage - 1) * _promptVersionPageSize, _promptVersionPage * _promptVersionPageSize);\n' +
  '    pvPaged.forEach(function(v) {');

// Add pagination UI at end of versions list (before closing html+= block)
// Find the pattern: end of forEach loop followed by }  then html += '</div>';
{
  const fp = 'src/renderer/pages/page-prompt-center.js';
  let src = fs.readFileSync(fp, 'utf8');
  // Replace the end of version forEach }); } with pagination
  const old_end = "    });\n  }\n  html += '</div>';";
  const new_end = "    });\n" +
    "    if (pvTotal > _promptVersionPageSize) {\n" +
    "      html += '<div style=\"display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:12px\">' +\n" +
    "        '<span style=\"color:var(--text-muted)\">第 ' + _promptVersionPage + ' / ' + pvTotalPages + ' 页，共 ' + pvTotal + ' 个版本</span>' +\n" +
    "        (_promptVersionPage > 1 ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_promptVersionPage--;renderPromptCenter()\">上一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>上一页</button>') +\n" +
    "        (_promptVersionPage < pvTotalPages ? '<button class=\"btn btn-outline btn-xs\" onclick=\"_promptVersionPage++;renderPromptCenter()\">下一页</button>' : '<button class=\"btn btn-outline btn-xs\" disabled>下一页</button>') +\n" +
    "        '</div>';\n" +
    "    }\n" +
    "  }\n" +
    "  html += '</div>';";
  if (src.includes(old_end)) {
    src = src.replace(old_end, new_end);
    fs.writeFileSync(fp, src);
    results.push('✓ prompt-center: 版本分页UI');
  } else {
    results.push('- skip prompt-center pagination UI (pattern not found)');
  }
}

results.forEach(r => console.log(r));
console.log('\n✅ Done');
