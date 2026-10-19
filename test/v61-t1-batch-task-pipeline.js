'use strict';

// V6.1 T1：流水线从已确认生产批次创建任务。此专项锁定“服务端派生摘要 + 同批用途幂等”
// 的边界，避免 renderer 重回自行统计字段/来源或重复点击形成多个生产任务。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const service = read('src/services/production-batch-task-service.ts');
const ipc = read('src/main/ipc/task.ts');
const renderer = read('src/renderer/pages/data-gateway/pipeline-batch-list.js');
const shell = read('src/renderer/pages/data-gateway/pipeline-shell.js');
const gateway = read('src/renderer/pages/page-data-gateway.js');
const packageJson = JSON.parse(read('package.json'));
const pipelineGate = packageJson.scripts['test:v61-t1-batch-task-pipeline'];

// TC61-TASK-001：摘要必须从确认批次的最高置信度窗口派生，且包含计划要求的事实字段。
assert(/preview\(input: Pick<CreateProductionBatchTaskInput, 'batch_id'>\)/.test(service));
assert(/ORDER BY confidence DESC,window_end DESC,id DESC LIMIT 1/.test(service));
for (const key of ['batch_no', 'process_code', 'data_quality_grade', 'process_window_id', 'field_count', 'source_import_batches', 'default_task_name', 'default_target_summary']) {
  assert(service.includes(key), `创建前摘要缺少 ${key}`);
}

// TC61-TASK-002：创建仍复用既有上下文写入与数据血缘消费，不能改为 renderer 伪造任务。
assert(/production_batch_id: batchId/.test(service));
assert(/historianImportService\.fillTaskFromWindowStats\(/.test(service));
assert(/recordConsumption\(\{ lineageIds: lineage\.map/.test(service));
assert(/createProcessHistorianReader\(db, \{ processCode: batch\.process_code, purpose: 'task' \}\)/.test(service),
  '任务上下文必须通过当前工艺的 task-purpose 统一读口取数');
assert(/reader\.readProcessWindow\(\{ start: window\.window_start, end: window\.window_end/.test(service),
  '任务聚合必须按已确认工艺窗调用统一读口');
assert(/for \(const source of point\.sources\) sources\.add\(source\.receiptId\)/.test(service),
  '每个规范点的完整回执来源必须并入任务来源');
assert(/sourceImportBatches = \[\.\.\.new Set\(Object\.values\(fieldSourceImportBatchesByField\)\.flat\(\)\)\]/.test(service),
  '任务来源必须覆盖逐字段所有canonical来源');
assert(/test\/v60-f3-production-batch-task\.js/.test(pipelineGate),
  'T1 专项必须串联真实 F3 工艺隔离与多回执行为门');

// TC61-TASK-003 / NEG：同批次同用途重试返回首个任务，且不得再次写入上下文/血缘。
assert(/WHERE production_batch_id=\? AND task_type=\? AND task_source=\?/.test(service));
assert(/evidence_status='batch_confirmed'/.test(service));
assert(/reused: true/.test(service));
assert(/reused: false/.test(service));

// TC61-TASK-004：IPC 只接受有限长度的可编辑名称/摘要；未登录先拒绝，创建端不信任 renderer 归属。
assert(/task:previewFromProductionBatch/.test(ipc));
assert(/ctx\.requireAuth\(\)/.test(ipc));
assert(/idempotency_key: z\.string\(\)\.trim\(\)\.min\(8\)\.max\(128\)\.optional\(\)/.test(ipc));
assert(/creator_user_id: currentUser\.id/.test(ipc));

// 流水线只展示服务端 preview，用户仅编辑两个受限文本字段；成功后提供三个在地去向。
assert(/window\.api\.task\.previewFromProductionBatch\(/.test(renderer));
assert(/id="blTaskName"[^>]*maxlength="200"/.test(renderer));
assert(/id="blTaskTarget"[^>]*maxlength="4000"/.test(renderer));
assert(/bl\.openCreatedTask/.test(renderer));
assert(/bl\.stayPipeline/.test(renderer));
assert(/bl\.viewBatchCard/.test(renderer));
assert(/_taskComposer\.busy = true/.test(renderer));
assert(/GwBatchList\.openTaskComposer/.test(shell), '批次组装行内入口也必须进入创建前摘要');
assert(!/dg\.pipelineCreateTaskFromBatch/.test(shell + gateway), '不得保留绕过创建前摘要的旧直接创建入口');

console.log('V6.1 T1 batch task pipeline checks passed');
