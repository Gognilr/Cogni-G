#!/usr/bin/env node
/**
 * empty-catch-census.js（P2-3）
 *
 * 全 src/ 静态防线：统计「真正空」的 catch 块——`catch {}` / `catch (e) {}`，花括号内只有
 * 空白、**既无语句也无注释**（最坏的一类：异常被彻底吞掉且无任何说明）。带注释的 catch
 * （如 `catch { /* cleanup-ignore *​/ }`）视为已说明，不计入。
 *
 * 按文件冻结基线（scripts/empty-catch-baseline.json），**只降不升**：任何文件的真正空 catch
 * 数超过基线即失败，阻止新增无说明空 catch（存量分级治理是渐进工作，不在本门强制清零）。
 *
 * 用法：
 *   node scripts/empty-catch-census.js            # 校验（超基线则 exit 1）
 *   node scripts/empty-catch-census.js --update    # 重写基线（清理存量后调用）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const BASELINE_PATH = path.join(__dirname, 'empty-catch-baseline.json');
const UPDATE = process.argv.includes('--update');

// 真正空 catch：catch (可选参数) { 只有空白 }。\s 含换行，故多行空块也命中；
// 带注释/语句的块因花括号间有非空白字符而不匹配。
const RE_EMPTY_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

function listSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...listSourceFiles(abs));
    } else if (/\.(ts|js)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(abs);
    }
  }
  return out;
}

const counts = {};
for (const file of listSourceFiles(SRC)) {
  const rel = path.relative(ROOT, file).replace(/\//g, '\\');
  const src = fs.readFileSync(file, 'utf8');
  const m = src.match(RE_EMPTY_CATCH);
  if (m && m.length > 0) counts[rel] = m.length;
}

const total = Object.values(counts).reduce((a, b) => a + b, 0);

if (UPDATE) {
  fs.writeFileSync(BASELINE_PATH, JSON.stringify({
    description: '真正空 catch（无语句无注释）按文件基线，只降不升。清理存量后用 --update 重写。',
    total,
    counts,
  }, null, 2) + '\n', 'utf8');
  console.log(`[empty-catch] 基线已更新：${Object.keys(counts).length} 文件 / 共 ${total} 处真正空 catch`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
} catch (e) {
  console.error(`✗ 无法读取基线 ${BASELINE_PATH}: ${e.message}；首次请运行 --update 生成`);
  process.exit(1);
}
const base = baseline.counts || {};

const regressions = [];
for (const [rel, n] of Object.entries(counts)) {
  const allowed = base[rel] || 0;
  if (n > allowed) regressions.push(`  · ${rel}: ${n} > 基线 ${allowed}（新增无说明空 catch）`);
}

if (regressions.length > 0) {
  console.error('✗ empty-catch 回潮：以下文件真正空 catch 数超过基线（请加说明注释或结构化处理，勿裸吞异常）：');
  console.error(regressions.join('\n'));
  console.error('  如确属合理清理，请加简短注释说明意图后再提交（注释即视为已说明，不计入）。');
  process.exit(1);
}

console.log(`✓ empty-catch 通过：${Object.keys(counts).length} 文件 / 共 ${total} 处真正空 catch，均未超基线（只降不升）`);
process.exit(0);
