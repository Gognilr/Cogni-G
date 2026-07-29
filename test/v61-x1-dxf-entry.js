/* V6.1 X1：DXF 只能从图谱编辑会话进入，且入口/确认都执行前置门。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
const readTools = source.indexOf("'<div id=\"pgReadTools\"");
const editTools = source.indexOf("'<div id=\"pgEditTools\"");
const importAction = "gwAction('pg.importDxf')";
const importIndex = source.indexOf(importAction);

assert(readTools !== -1 && editTools !== -1, '应保留读写工具栏容器');
assert(importIndex > editTools, 'DXF 入口必须归入编辑工具栏');
assert(source.indexOf(importAction, readTools) === -1 || source.indexOf(importAction, readTools) > editTools,
  '只读工具栏不得保留 DXF 入口');

const accessStart = source.indexOf('async function _pgEnsureDxfEditAccess()');
const importStart = source.indexOf('window.pgImportDxf = async function ()');
const confirmStart = source.indexOf('window.pgDxfConfirmImport = async function ()');
assert(accessStart !== -1, '应有 DXF 编辑会话前置门');
assert(source.indexOf('!_pgEditMode', accessStart) !== -1, '前置门必须检查编辑模式');
assert(source.indexOf("currentUserInfo.role !== 'admin'", accessStart) !== -1, '前置门必须检查管理员角色');
assert(source.indexOf("window.featureVisible('dxf.import')", accessStart) !== -1, '前置门必须检查 DXF 许可证');
assert(source.indexOf('_pgRequestEditToken()', accessStart) !== -1, '前置门必须检查 graph.edit token');
assert(source.indexOf('_pgEnsureDxfEditAccess()', importStart) !== -1, 'DXF 入口必须调用前置门');
assert(source.indexOf('Object.keys(_pgPendingChanges).length > 0', importStart) !== -1, 'DXF 入口必须处理未保存变更');
assert(source.indexOf('window.pgSaveChanges()', importStart) !== -1, '未保存变更时必须先保存');
assert(source.indexOf('_pgEnsureDxfEditAccess()', confirmStart) !== -1, 'DXF 确认必须再次调用前置门');

console.log('V6.1 X1 DXF entry checks passed');
