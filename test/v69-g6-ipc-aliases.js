const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const preloadSource = fs.readFileSync(path.join(root, 'src/main/preload.ts'), 'utf8');
const calls = [];
let exposedApi;
const electron = {
  contextBridge: { exposeInMainWorld: (_name, api) => { exposedApi = api; } },
  ipcRenderer: { invoke: (channel, ...args) => { calls.push({ channel, args }); return Promise.resolve(); } },
};
const compiled = ts.transpileModule(preloadSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const sandbox = {
  exports: {},
  module: { exports: {} },
  require: name => {
    if (name === 'electron') return electron;
    if (name === 'node:crypto' || name === 'crypto') return require('node:crypto');
    throw new Error(`Unexpected preload dependency: ${name}`);
  },
  process: { env: {} }, console, Buffer, URL, setTimeout, clearTimeout,
};
vm.runInNewContext(compiled, sandbox, { filename: 'preload.js' });
assert.ok(exposedApi, 'G6_PRELOAD_EXPOSES_API');

const registration = { recordId: 'REG-7' };
exposedApi.report.exportPdf('<p>pdf</p>', 'TASK-1', 'en');
exposedApi.report.exportPdfRegistered('<p>pdf</p>', 'TASK-1', registration, 'en');
exposedApi.report.exportDoc('<p>doc</p>', 'TASK-2', 'zh');
exposedApi.report.exportDocRegistered('<p>doc</p>', 'TASK-2', registration, 'zh');
exposedApi.graph.listAll('FCC');
exposedApi.graph.list();

assert.deepEqual(calls.map(({ channel }) => channel), [
  'report:exportPdf', 'report:exportPdf', 'report:exportDoc',
  'report:exportDoc', 'graph:listAll', 'graph:listAll',
], 'G6_CHANNEL_ALIAS_TARGETS');
assert.deepEqual(calls[0].args, ['<p>pdf</p>', 'TASK-1', undefined, 'en'], 'G6_PDF_ORDINARY_ARGUMENT_SHAPE');
assert.deepEqual(calls[1].args, ['<p>pdf</p>', 'TASK-1', registration, 'en'], 'G6_PDF_REGISTERED_ARGUMENT_SHAPE');
assert.deepEqual(calls[2].args, ['<p>doc</p>', 'TASK-2', undefined, 'zh'], 'G6_DOC_ORDINARY_ARGUMENT_SHAPE');
assert.deepEqual(calls[3].args, ['<p>doc</p>', 'TASK-2', registration, 'zh'], 'G6_DOC_REGISTERED_ARGUMENT_SHAPE');
assert.deepEqual(calls[4].args, ['FCC'], 'G6_GRAPH_LIST_ALL_PROCESS_CODE_ARGUMENT');
assert.deepEqual(calls[5].args, [], 'G6_GRAPH_LIST_EMPTY_ARGUMENTS');

const handlers = fs.readFileSync(path.join(root, 'src/main/ipc/system.ts'), 'utf8');
const graphHandler = fs.readFileSync(path.join(root, 'src/main/ipc/graph.ts'), 'utf8');
for (const channel of ['report:exportPdf', 'report:exportDoc']) {
  assert.equal((handlers.match(new RegExp(`ipcMain\\.handle\\('${channel.replace(':', '\\:')}'`, 'g')) || []).length, 1,
    `G6_${channel.replace(':', '_').toUpperCase()}_SINGLE_SHARED_HANDLER`);
}
assert.match(graphHandler, /ipcMain\.handle\('graph:listAll',\s*\(_event,\s*processCode\?:\s*string\)/, 'G6_GRAPH_HANDLER_PROCESS_CODE_SIGNATURE');

console.log('[v69-g6] PASS PDF ordinary/registered shapes + shared handler; DOC ordinary/registered shapes + shared handler; GRAPH listAll/list shapes + handler');
