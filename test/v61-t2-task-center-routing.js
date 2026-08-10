'use strict';

// V6.1 T2：普通新建任务必须按真实运行模式分流。该专项覆盖 DEVELOPMENT 的
// 非生产证据提示，以及 PRODUCTION 在无已确认批次时不渲染可提交空表单。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const code = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/task.ts'), 'utf8');
const repository = fs.readFileSync(path.join(root, 'src/repositories/task-repository.ts'), 'utf8');

// TC61-TASK-006：DEVELOPMENT 明确给出两个入口；研发任务未绑定批次时不伪装成生产证据。
assert(/创建研发任务/.test(code), 'DEVELOPMENT 必须提供“创建研发任务”分流');
assert(/从生产批次创建/.test(code), 'DEVELOPMENT 必须提供“从生产批次创建”分流');
assert(/研发任务未绑定生产批次，属于非生产证据/.test(code), '研发任务必须显式标注非生产证据');

// TC61-TASK-007：批次分流只列 confirmed 事实，创建必须复用 T1 的受控 IPC。
assert(/batch\.status === 'confirmed'/.test(code), '任务中心只能把已确认生产批次提供给创建表单');
assert(/window\.api\.task\.createFromProductionBatch\(/.test(code), '从批次创建必须复用受控批次建任务服务');
assert(/idempotency_key: 'task-center-batch-/.test(code), '批次创建请求必须携带幂等关联键');

// TC61-TASK-008 / NEG：PRODUCTION 无批次时只能引导回流水线，不能先渲染普通表单再失败。
// V6.4 O64-3 收口时修：U4 把已确认批次改存到 `_ctConfirmedBatchesCache`（切换创建方式不再销毁重建），
// 本断言原先硬编码旧局部变量名 `confirmedBatches`，能力还在、令牌对不上，于是恒红。
// 判据改为守"PRODUCTION 且无已确认批次时先阻断"这个性质本身，不锁死持有它的变量叫什么。
assert(/runtimeMode === 'PRODUCTION' && !\w*[Cc]onfirmedBatch\w*\.length/.test(code), 'PRODUCTION 无批次必须在表单前阻断');
assert(/暂无可用的已确认生产批次/.test(code), '必须显示无可用批次的明确空态');
assert(/前往导入流水线/.test(code) && /task\.goToImportPipeline/.test(code), '空态必须提供前往导入流水线动作');
assert(/'task\.goToImportPipeline': function \(\) \{ closeModal\(\); switchPage\('page-data-gateway'\); \}/.test(code), '导入流水线动作必须关闭空态并打开数据接入页');

// TC61-TASK-009 / NEG：前端只是提前阻断，后端仍按实际 PRODUCTION 模式 fail-closed。
assert(/runtimeMode === 'PRODUCTION' && !productionBatchId/.test(repository), 'repository 必须继续拒绝未绑定批次的 PRODUCTION 创建');
assert(/task:createFromProductionBatch/.test(ipc), '批次路径必须经过已有服务端 IPC');
assert(/只能从已确认的生产批次创建任务/.test(fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8')), '服务端必须继续拒绝未确认批次');

// TC61-TASK-010 / NEG：运行模式读取失败或返回未知值时，前端也必须 fail-closed，
// 不得默认 DEVELOPMENT 后暴露研发任务入口。
assert(/var runtimeMode = null;/.test(code), '运行模式必须从未确认态开始，禁止默认 DEVELOPMENT');
assert(/if \(!runtimeMode\)/.test(code), '无法确认运行模式时必须在渲染创建表单前阻断');
assert(/无法确认当前数据模式/.test(code) && /task\.retryCreateModal/.test(code), '阻断态必须说明原因并提供显式重试动作');
assert(!/window\._runtimeMode \|\| 'DEVELOPMENT'/.test(code), '禁止在运行模式读取失败时回退 DEVELOPMENT');

console.log('V6.1 T2 task center routing checks passed');
