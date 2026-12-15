'use strict';
// 只运行案例页、公共令牌缓存、会话鉴权和 IPC；服务边界记录调用，不读写业务库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const read = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const admin = { id: 1, username: 'a', display_name: '甲', role: 'admin' };
const operator = { id: 2, username: 'b', display_name: '乙', role: 'operator' };
let clock = 0;
function load(file, imports) {
  const js = ts.transpileModule(read('main/' + file + '.ts'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText;
  const exports = {};
  const inject = name => {
    if (!Object.hasOwn(imports, name)) throw new Error('未隔离的依赖：' + name);
    return imports[name];
  };
  vm.runInNewContext(js, { require: inject, exports, AbortController, Date: class extends Date {
    static now() { return clock; }
  }, setInterval: () => ({}) }, { filename: file });
  return exports;
}
const caps = load('ipc-capabilities', { uuid: require('uuid') });
const manager = caps.capabilityManager;
const context = load('ipc-context', {
  path, './utils/rate-limiter': load('utils/rate-limiter', {}), './ipc-capabilities': caps,
  '../repositories/settings-repository': {}, './entity-access-guard': {}
});
const handlers = {};
const writes = [];
const service = name => (...args) => { writes.push([name, ...args]); return { inserted: 1 }; };
const imports = {
  electron: { ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } },
  '../ipc-capabilities': caps, '../ipc-result': load('ipc-result', {}),
  '../../services/sop-service': { sopService: { createRevision: service('revision'), issue: service('issue') } },
  '../../services/batch-trace-service': { batchTraceService: { seedFromAllTasks: service('seed') } },
  '../../services/batch-lineage-event-service': {}, '../database': {}, '../ipc-policy': {}, zod: require('zod')
};
load('ipc/sop', imports).registerSopHandlers(context.createIpcContext());
load('ipc/trace', imports).registerTraceHandlers(context.createIpcContext());
function reset(actor) {
  context.setCurrentUser(actor);
  manager.clearAll();
  writes.length = 0;
}
function page(actor = admin) {
  reset(actor);
  const prompts = [], notices = [], calls = [];
  const route = name => async (...args) => {
    calls.push(name);
    return handlers[name](null, ...args);
  };
  const ui = vm.createContext({
    currentUserInfo: actor, currentPage: 'page-case-review', prompts, notices, calls,
    t: key => key, gwParseNum: Number, gwRegisterActions() {}, gwApiErr: (r, fallback) => r?.errorCode || fallback,
    showToast: (msg, type) => notices.push([msg, type]),
    requestCapabilityToken: async op => { prompts.push(op); return manager.issue(op); },
    document: { getElementById: () => null, addEventListener(event, fn) { if (event === 'click') this.click = fn; } },
    api: {
      sop: { createRevision: route('sop:createRevision'), issue: route('sop:issue'),
        list: async () => ({ ok: true, data: [] }), reportHtml: async () => ({ ok: true, data: '<p>样例</p>' }) },
      trace: { seedAll: route('trace:seedAll'), listCodes: async () => ({ ok: true, data: [] }) },
      report: {}
    }
  });
  ui.window = ui;
  const app = read('renderer/app.js');
  vm.runInContext('var _capRequestVersion = 0;\n' + app.slice(app.indexOf('var _capTokenCache ='), app.indexOf('window.withCapability = withCapability;')), ui);
  vm.runInContext(read('renderer/pages/page-case-review.js'), ui);
  return ui;
}

test('操作员持真实有效的 SOP 令牌仍不能签发或修订', () => {
  reset(operator);
  const token = manager.issue('sop.edit');
  for (const action of ['sop:issue', 'sop:createRevision']) {
    const r = handlers[action](null, 12, token);
    assert.equal(writes.length, 0, action);
    assert.equal(r.ok, false);
    assert.notEqual(r.errorCode, 'CAPABILITY_REQUIRED');
  }
});
test('管理员令牌缺失、错用途、错主体、过期，均未进入服务', () => {
  reset(admin);
  const revise = token => handlers['sop:createRevision'](null, 12, token);
  for (const token of [undefined, manager.issue('trace.edit'), manager.issue('sop.edit', operator.id)]) {
    assert.equal(revise(token).errorCode, 'CAPABILITY_REQUIRED');
  }
  const token = manager.issue('sop.edit');
  clock += manager.ttlFor('sop.edit') + 1;
  assert.equal(revise(token).errorCode, 'CAPABILITY_REQUIRED');
  assert.equal(writes.length, 0);
});
test('实际点击委托：管理员通过，主体来自主进程，服务仅收到原有字段', async () => {
  const ui = page();
  const button = { getAttribute: key => key === 'data-sop-id' ? '12' : 'revision' };
  ui.document.click({ target: { closest: () => button } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [['revision', 12, { userId: 1, name: '甲', role: 'admin' }]]);
  assert.equal(ui.notices.at(-1)[1], 'success');
});
test('页面拦截非管理员，取消或切换会话不提交', async () => {
  const ui = page(operator);
  await ui.caseCreateSopRevision(12);
  await ui.caseIssueSop(12);
  await ui.caseSeedGenealogy();
  assert.equal(ui.prompts.length, 0);
  assert.equal(ui.calls.length, 0);
  const other = page();
  other.requestCapabilityToken = async () => null;
  await other.caseCreateSopRevision(12);
  assert.equal(other.notices.at(-1)?.[1], 'info');
  other.requestCapabilityToken = async op => { other.currentUserInfo = operator; return manager.issue(op); };
  await other.caseCreateSopRevision(12);
  assert.equal(other.calls.length, 0);
  assert.equal(writes.length, 0);
});
for (const [action, op] of [['caseCreateSopRevision', 'sop.edit'], ['caseIssueSop', 'sop.edit'], ['caseSeedGenealogy', 'trace.edit']]) {
  test(action + '：令牌过期不自动重放，再次点击才重新验证', async () => {
    const ui = page();
    await ui[action](12);
    clock += manager.ttlFor(op) + 1;
    await ui[action](12);
    assert.equal(writes.length, 1);
    assert.equal(ui.calls.length, 2);
    assert.deepEqual(ui.prompts, [op]);
    assert.equal(ui.notices.at(-1)[1], 'error');
    await ui[action](12);
    assert.deepEqual(ui.prompts, [op, op]);
    assert.equal(writes.length, 2);
  });
}
test('过期只清本操作；迟到的失败不覆盖新令牌', async () => {
  const ui = page();
  await ui.caseSeedGenealogy();
  await ui.caseIssueSop(12);
  const issue = ui.api.sop.issue;
  ui.api.sop.issue = async () => {
    ui.clearCapabilityTokenCache('sop.edit');
    await ui.acquireCapabilityToken('sop.edit');
    return { ok: false, errorCode: 'CAPABILITY_EXPIRED' };
  };
  await ui.caseIssueSop(12);
  ui.api.sop.issue = issue;
  await ui.caseIssueSop(12);
  await ui.caseSeedGenealogy();
  assert.deepEqual(ui.prompts, ['trace.edit', 'sop.edit', 'sop.edit']);
  assert.equal(writes.length, 4);
});
test('取消导出、异常或未知回执不报成功；明确成功才提示', async () => {
  const ui = page();
  for (const [reply, type] of [[{ canceled: true }, 'info'], [null, 'error'], [{}, 'error'],
    [{ ok: false }, 'error'], [new Error('ipc'), 'error'], [{ ok: true, filePath: 'sample.doc' }, 'success']]) {
    ui.api.report.exportDocRegistered = async () => { if (reply instanceof Error) throw reply; return reply; };
    await ui.caseExportSop(12);
    assert.equal(ui.notices.pop()[1], type);
  }
  assert.equal(writes.length, 0);
});

test('Q153 经济关闭不调用核算，实收草稿编号才成功；重入和切换账号不写', async () => {
  const ui = page(operator);
  ui.moduleEnabled = () => false;
  const calls=[];
  ui.api.econ={ calcTask:async () => { throw Error('不得调用'); } };
  ui.api.sop.generate=async (id, token) => {
    calls.push(id);
    manager.verify(token, 'sop.edit', {reusable:true});
    return {ok:true,data:{sopId:7}};
  };
  await Promise.all([ui.caseGenerateSop(3), ui.caseGenerateSop(3)]);
  assert.deepEqual(calls,[3]);
  assert.deepEqual(ui.prompts,['sop.edit']);
  assert.deepEqual(ui.notices.at(-1),['SOP 草稿已生成','success']);
  ui.api.sop.generate=async () => ({ok:true,data:{}});
  await ui.caseGenerateSop(3);
  assert.equal(ui.notices.at(-1)[1],'error');
  ui.moduleEnabled=()=>true;
  ui.api.econ.calcTask=async () => ({ok:true,data:{status:'incomplete'}});
  await ui.caseGenerateSop(3);
  assert.equal(ui.notices.at(-1)[0],'经济输入不完整，不能以该批次生成 SOP');
  ui.api.econ.calcTask=async () => { ui.currentUserInfo=admin; return {ok:true,data:{status:'complete'}}; };
  ui.api.sop.generate=async id=>{calls.push(id);};
  await ui.caseGenerateSop(3);
  assert.deepEqual(calls,[3]);
});
