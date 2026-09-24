'use strict';

// V6.1 T2 / V6.8 B1：普通新建任务必须按真实运行模式分流。正式模式允许文件来源任务，
// 但要求选用当前账号可见的工艺；批次路径仍使用受控批次创建服务。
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

// B1：正式模式默认走文件来源；工艺选择来自服务端按用户授权过滤的图谱接口。
assert(/requestedPath === 'production_batch' \? 'production_batch' : 'file_source'/.test(code), 'PRODUCTION 默认创建文件来源任务');
assert(/window\.api\.graph\.listProcesses\(\)/.test(code) && /id="ctProcessCode"/.test(code), '文件来源表单必须要求选择可见工艺');
assert(/creationPath === 'file_source' && !processCode/.test(code), '文件来源表单缺少工艺时不得提交');
assert(/process_code: creationPath === 'file_source' \? processCode/.test(code), '文件来源创建请求必须携带工艺');
// 明确切到批次路径但无可用批次时，用户仍能直接进入文件来源任务表单。
assert(/暂无可用的已确认生产批次/.test(code), '必须显示无可用批次的明确空态');
assert(/task\.createFileSourceTask/.test(code) && /新建任务（导入或录入数据）/.test(code), '无批次空态必须提供导入或录入数据的空任务入口');
assert(/'task\.createFileSourceTask': function \(\) \{ closeModal\(\); showCreateTaskModal\('file_source'\); \}/.test(code), '文件来源入口必须打开创建表单');

// B1：前端不能代替后端授权与工艺校验，正式模式需登录、校验工艺范围。
assert(/runtimeMode === 'PRODUCTION' && !productionBatchId && !processCode/.test(repository), 'repository 必须拒绝缺少工艺的正式模式任务');
assert(/process_defs WHERE process_code=\?/.test(repository), 'repository 必须校验文件来源工艺已注册');
assert(/if \(!cu\) return ipcErr\('UNAUTHORIZED'/.test(ipc), '正式模式文件来源建任务必须有已登录用户');
assert(/productionBatchAccessService\.assertProcessScope\(cu, processCode\)/.test(ipc), '正式模式文件来源建任务必须校验工艺范围');
assert(/PRODUCTION_PROCESS_REQUIRED/.test(ipc), 'IPC 缺工艺时必须 fail-closed');
assert(/task:createFromProductionBatch/.test(ipc), '批次路径必须经过已有服务端 IPC');
assert(/只能从已确认的生产批次创建任务/.test(fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8')), '服务端必须继续拒绝未确认批次');
assert(/task_repository\.createTask|taskRepository\.createTask/.test(fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8')), '批次路径必须继续由受控服务创建任务');

// TC61-TASK-010 / NEG：运行模式读取失败或返回未知值时，前端也必须 fail-closed，
// 不得默认 DEVELOPMENT 后暴露研发任务入口。
assert(/var runtimeMode = null;/.test(code), '运行模式必须从未确认态开始，禁止默认 DEVELOPMENT');
assert(/if \(!runtimeMode\)/.test(code), '无法确认运行模式时必须在渲染创建表单前阻断');
assert(/无法确认当前数据模式/.test(code) && /task\.retryCreateModal/.test(code), '阻断态必须说明原因并提供显式重试动作');
assert(!/window\._runtimeMode \|\| 'DEVELOPMENT'/.test(code), '禁止在运行模式读取失败时回退 DEVELOPMENT');

console.log('V6.1 T2 task center routing checks passed');
