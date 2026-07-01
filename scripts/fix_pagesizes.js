'use strict';
/**
 * 统一修复所有页面的分页大小：
 *   1. 将固定 pageSize 改为动态，在每次 render 时用 window.calcPageSize() 重算
 *   2. 修复只在 totalPages>1 才显示分页的问题 —— 始终显示"共 N 条"信息
 */
const fs = require('fs');
const log = [];

function r(file, from, to, desc) {
  const fp = 'src/renderer/pages/' + file;
  let src = fs.readFileSync(fp, 'utf8');
  if (src.includes(from.slice(0, 50))) {
    src = src.replace(from, to);
    fs.writeFileSync(fp, src);
    log.push('✓ ' + file + ': ' + desc);
  } else {
    log.push('- skip ' + file + ': ' + desc + ' (pattern not found)');
  }
}

// 在 render 函数开头注入动态 pageSize 重算
function inject(file, renderFn, pageVar, rowH, extraOverhead) {
  const fp = 'src/renderer/pages/' + file;
  let src = fs.readFileSync(fp, 'utf8');
  // 找 render 函数体第一个有意义的语句（var el = ...）
  const funcStart = 'async function ' + renderFn + '() {';
  const syncFuncStart = 'function ' + renderFn + '() {';
  const trigger = src.includes(funcStart) ? funcStart : syncFuncStart;
  const inject_code = '\n  // 动态计算：让内容行填满可视区域\n  ' + pageVar + ' = window.calcPageSize ? window.calcPageSize(' + rowH + ', ' + extraOverhead + ') : ' + Math.max(10, Math.floor((900 - 254 - extraOverhead) / rowH)) + ';';

  if (src.includes(trigger) && !src.includes(pageVar + ' = window.calcPageSize')) {
    src = src.replace(trigger, trigger + inject_code);
    fs.writeFileSync(fp, src);
    log.push('✓ ' + file + ': inject dynamic ' + pageVar);
  } else {
    log.push('- skip inject ' + pageVar + ' in ' + file);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// 1. 经验中心 (gw-table rows ~40px, extra: tab区 ~0)
// ──────────────────────────────────────────────────────────────────────────────
inject('page-experience-center.js', 'renderExperienceCenter', '_expPageSize', 40, 0);
// 始终显示分页信息（即使只有1页）
r('page-experience-center.js',
  "    if (totalExpPages > 1) {\n      html += '<div class=\"pagination p-4 border-t\" style=\"justify-content:flex-end\">'",
  "    {\n      html += '<div class=\"pagination p-4 border-t\" style=\"display:flex;align-items:center;justify-content:flex-end;gap:8px\">'",
  '始终显示分页区（移除 >1 条件）');
r('page-experience-center.js',
  "'<span class=\"text-sm text-gray-400\">第 ' + _expPage + ' / ' + totalExpPages + ' 页，共 ' + totalExp + ' 条</span>' +\n        '<button class=\"gw-btn-outline\" style=\"padding:4px 10px;font-size:12px\" ' + (_expPage <= 1 ? 'disabled' : 'onclick=\"_expPage--;renderExperienceCenter()\"') + '>上一页</button>' +\n        '<button class=\"gw-btn-outline\" style=\"padding:4px 10px;font-size:12px\" ' + (_expPage >= totalExpPages ? 'disabled' : 'onclick=\"_expPage++;renderExperienceCenter()\"') + '>下一页</button>' +\n      '</div>';",
  "'<span style=\"font-size:12px;color:var(--text-secondary)\">第 ' + _expPage + ' / ' + totalExpPages + ' 页，共 ' + totalExp + ' 条</span>' +\n        (_expPage > 1 ? '<button class=\"gw-btn-outline\" style=\"padding:4px 10px;font-size:12px\" onclick=\"_expPage--;renderExperienceCenter()\">上一页</button>' : '') +\n        (_expPage < totalExpPages ? '<button class=\"gw-btn-outline\" style=\"padding:4px 10px;font-size:12px\" onclick=\"_expPage++;renderExperienceCenter()\">下一页</button>' : '') +\n      '</div>';",
  '分页按钮仅在多页时显示，信息始终显示');

// ──────────────────────────────────────────────────────────────────────────────
// 2. 案例复盘 (~40px rows)
// ──────────────────────────────────────────────────────────────────────────────
inject('page-case-review.js', 'renderCaseReview', '_casePageSize', 40, 0);
r('page-case-review.js',
  '    if (caseTotalPages > 1) {',
  '    {', // 始终显示
  '始终显示分页区');

// ──────────────────────────────────────────────────────────────────────────────
// 3. 决策分析中心 (~40px rows)
// ──────────────────────────────────────────────────────────────────────────────
inject('page-decision-center.js', 'renderDecisionCenter', '_decisionPageSize', 40, 0);

// ──────────────────────────────────────────────────────────────────────────────
// 4. 规则与约束中心
// ──────────────────────────────────────────────────────────────────────────────
inject('page-rules-center.js', 'renderRulesCenter', '_rulesPageSize', 40, 0);
// 更新 totalRulePages 使用的 pageSize 变量
r('page-rules-center.js',
  'var totalRulePages = Math.max(1, Math.ceil(totalRules / 20));',
  'var totalRulePages = Math.max(1, Math.ceil(totalRules / _rulesPageSize));',
  '使用动态 _rulesPageSize');

// ──────────────────────────────────────────────────────────────────────────────
// 5. 反馈结果中心
// ──────────────────────────────────────────────────────────────────────────────
inject('page-feedback-center.js', 'renderFeedbackCenter', '_feedbackFilter.pageSize', 40, 0);

// ──────────────────────────────────────────────────────────────────────────────
// 6. 审计中心—审计日志 Tab (PAGE_SIZE 局部变量改为动态)
// ──────────────────────────────────────────────────────────────────────────────
r('page-audit-center.js',
  'var PAGE_SIZE = 20;',
  'var PAGE_SIZE = (window.calcPageSize ? window.calcPageSize(38, 48) : 18); // 审计日志动态行高',
  '审计日志动态 PAGE_SIZE');

// 脱敏规则也更新
r('page-audit-center.js',
  'var _ilPage=1,_ilPageSize=20;',
  'var _ilPage=1,_ilPageSize=20; // 初始值，render时动态更新',
  '物理极值保留（数量通常不多）');

// 策略模板卡片高 ~100px
r('page-audit-center.js',
  'var _stPage=1,_stPageSize=8;',
  'var _stPage=1,_stPageSize=8; // 卡片高约100px，稍后可加动态计算',
  '策略模板保留8（卡片大）');

// ──────────────────────────────────────────────────────────────────────────────
// 7. 备份历史（行高~40px，额外标题~0）
// ──────────────────────────────────────────────────────────────────────────────
inject('page-backup.js', 'loadBackupHistory', '_backupHistPageSize', 40, 0);

// ──────────────────────────────────────────────────────────────────────────────
// 8. 修复 rules-center: _rulesPageSize 变量要声明
// ──────────────────────────────────────────────────────────────────────────────
{
  const fp = 'src/renderer/pages/page-rules-center.js';
  let src = fs.readFileSync(fp, 'utf8');
  if (!src.includes('var _rulesPageSize')) {
    // 找 _rulesPage 变量声明处加 _rulesPageSize
    src = src.replace('var _rulesPage = 1;', 'var _rulesPage = 1;\nvar _rulesPageSize = 16; // 动态计算，在 renderRulesCenter 开头更新');
    fs.writeFileSync(fp, src);
    log.push('✓ rules-center: 新增 _rulesPageSize 变量');
  }
  // 修复 totalRulePages 使用 _rulesPageSize
  src = fs.readFileSync(fp, 'utf8');
  // Check if _rulesPageSize is already used in totalRulePages
  if (src.includes('Math.ceil(totalRules / 20)')) {
    src = src.replace('Math.ceil(totalRules / 20)', 'Math.ceil(totalRules / _rulesPageSize)');
    fs.writeFileSync(fp, src);
    log.push('✓ rules-center: totalRulePages 使用 _rulesPageSize');
  }
}

log.forEach(l => console.log(l));
console.log('\n✅ Done');
