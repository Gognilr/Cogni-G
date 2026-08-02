'use strict';

/* V6.2 唯一状态源真值门：不替代生产声明证据，只防止测试闭环状态、完成记录和依赖边界漂移。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const listPath = path.join(root, 'docs/V6.2/list.md');
const source = fs.readFileSync(listPath, 'utf8');
const lines = source.split(/\r?\n/);
const expectedIds = [
  'D0', 'G0', 'G1', 'G2', 'G3', 'G4',
  'I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7',
  'C1', 'C2', 'C3', 'C4', 'C5', 'C6',
  'W1', 'W2', 'W3', 'W4', 'W5', 'W6',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'O1', 'O2', 'O3', 'O4', 'O5', 'O6', 'O7',
  'V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8',
];
const done = '✅';
const pending = '⏸';
const taskRows = lines.map((line, index) => {
  const match = line.match(/^\|\s*([A-Z]\d+)\s*\|\s*([^|]+)\|/);
  return match ? { id: match[1], status: match[2].trim(), line: index + 1 } : null;
}).filter(Boolean);

assert.deepStrictEqual(taskRows.map(row => row.id), expectedIds, '任务 ID/依赖顺序发生漂移');
assert.strictEqual(new Set(taskRows.map(row => row.id)).size, expectedIds.length, '任务 ID 重复');
assert(taskRows.every(row => row.status === done || row.status === pending), '存在未定义任务状态');

const completed = taskRows.filter(row => row.status === done);
const pendingRows = taskRows.filter(row => row.status === pending);
const statusById = new Map(taskRows.map(row => [row.id, row.status]));
if (statusById.get('O6') === pending) assert.strictEqual(statusById.get('O7'), pending, 'O7 不得早于 O6 现场试点');
if (statusById.get('O7') === done) assert.strictEqual(statusById.get('O6'), done, 'O7 不得早于 O6 完成');
if (statusById.get('V7') === done) assert.strictEqual(statusById.get('O6'), done, 'V7 不得早于 O6 完成');
if (statusById.get('V7') === pending) assert.strictEqual(statusById.get('V8'), pending, 'V8 不得早于 V7 现场验收');
if (statusById.get('V8') === done) assert.strictEqual(statusById.get('V7'), done, 'V8 不得早于 V7 完成');

const completionStart = lines.findIndex(line => line.includes('完成记录'));
assert(completionStart >= 0, '缺少完成记录章节');
const completionLines = lines.slice(completionStart);
for (const row of completed) {
  const headingIndexes = completionLines.reduce((indexes, line, index) => {
    if (line.startsWith('### ') && line.includes(` ${row.id} `)) indexes.push(index);
    return indexes;
  }, []);
  const headingIndex = headingIndexes.at(-1);
  assert(headingIndex >= 0, `${row.id} 标记完成但没有完成记录`);
  const nextHeading = completionLines.slice(headingIndex + 1).findIndex(line => line.startsWith('### '));
  const record = completionLines.slice(headingIndex, nextHeading < 0 ? completionLines.length : headingIndex + 1 + nextHeading).join('\n');
  assert(/测试|验证|门禁|verify|tsc|build|exit 0/i.test(record), `${row.id} 完成记录缺少可执行验证证据`);
}

for (const row of pendingRows) {
  const headingIndexes = completionLines.reduce((indexes, line, index) => {
    if (line.startsWith('### ') && line.includes(` ${row.id} `)) indexes.push(index);
    return indexes;
  }, []);
  const heading = headingIndexes.length ? completionLines[headingIndexes.at(-1)] : null;
  assert(heading && heading.includes(pending), `${row.id} 待定状态缺少外部阻塞说明`);
}

const h3Record = completionLines.find(line => line.startsWith('### ') && line.includes(' H3 '));
assert(h3Record && completionLines.slice(completionLines.indexOf(h3Record)).some(line => line.includes('test:v62-h3-topology') && /通过|exit 0|\d+\/\d+/.test(line)), 'H3 专项门证据未登记');

console.log(`[v62-list-truth] PASS ${taskRows.length} 项任务：${completed.length} 项测试闭环完成，${pendingRows.length} 项保持外部待定`);
