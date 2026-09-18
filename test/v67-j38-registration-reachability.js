'use strict';
/**
 * V6.7 J38 · 「训练收据 → 候选模型」这条路在**界面上**必须真的走得到。
 *
 * 缺陷背景（2026-09-17 装机复验实测）：J34/J35/J36 把注册闸的产品判据一条条修通、
 * J37 又把授权表单的枚举补全之后，M6 的判据「ml_model_registry 真的落行」**依然不可达**，
 * 因为路的两端都没有入口：
 *   ① 业务职责授权表单挂在「生产范围授权」按钮里，而那个按钮对**管理员**和**当前用户**
 *      都不渲染 —— 首客机上只有一个 admin 用户（他自己），于是表单根本打不开；
 *   ② `modelRegistry:registerCandidate` 的 IPC 通道一直在，但 preload 没桥给渲染层、
 *      渲染层没有任何调用方、训练完成也没人自动注册 —— 注册这一步在界面上不存在。
 *
 * 判据守**可达性**，不守措辞：按钮在不在无条件渲染的位置、桥有没有搭、渲染层有没有调用方。
 * 只断言"某个字符串出现过"会被一个写在 `u.role !== 'admin'` 分支里的按钮骗过去
 * ——那正是这次的缺陷形态。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const settings = read('src', 'renderer', 'pages', 'page-settings.js');
const monitor = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
const preload = read('src', 'main', 'preload.ts');
const ipc = read('src', 'main', 'ipc', 'model-registry.ts');

let passed = 0;
const ok = () => { passed += 1; };

/** 取出 `开始` 到其后第一个 `结束` 之间的区间（用于判断某处是否落在条件分支里）。 */
function span(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `没找到区间起点：${start}`);
  const to = source.indexOf(end, from);
  assert.ok(to > from, `没找到区间终点：${end}`);
  return [from, to];
}

// ── ① 业务职责授权入口必须对每一行无条件渲染 ────────────────────────────────
const dutyAt = settings.indexOf("gwAction('settings.manageDuties'");
assert.ok(dutyAt >= 0, '用户列表必须给出业务职责授权入口（settings.manageDuties）');
ok();

const [roleFrom, roleTo] = span(settings, "(u.role !== 'admin'", ": '') +");
assert.ok(dutyAt < roleFrom || dutyAt > roleTo,
  '业务职责授权入口不得落在 `u.role !== \'admin\'` 分支里：'
  + 'governance_acl_grants 没有任何管理员旁路（assertAccess 逐条查授权行），'
  + '把入口藏在非管理员分支里 = 管理员永远授不出模型注册要的那条权限');
ok();

// 名字格右上角也有一处 `(isCurrentUser ? 「（当前）」…`，要取的是**操作列**那一处；
// 取错区间会把无条件渲染的按钮误判成"落在分支里"（本门第一版就是这么假红的）。
const selfFrom = settings.lastIndexOf('(isCurrentUser');
assert.ok(selfFrom > 0, '没找到操作列的 isCurrentUser 分支');
const selfTo = settings.indexOf("t('启用') + '</button>')", selfFrom);
assert.ok(selfTo > selfFrom, '没找到操作列 isCurrentUser 分支的终点');
assert.ok(dutyAt < selfFrom || dutyAt > selfTo,
  '业务职责授权入口不得落在 `isCurrentUser` 分支里：首客机上只有一个 admin 用户（他自己），'
  + '入口只要对当前用户不渲染，这条权限就在产品里授不出去');
ok();

assert.ok(settings.includes('window.settingsManageDuties = async function'),
  '业务职责授权必须有自己的弹层函数（settingsManageDuties）');
assert.ok(settings.includes("'settings.manageDuties':"),
  'settings.manageDuties 必须注册进 gwAction 动作表，否则按钮点了没反应（未注册即 loud 报错）');
ok();

// ── ② 注册候选这条路：IPC → preload → 渲染层，三段都要接上 ──────────────────
assert.ok(ipc.includes("ipcMain.handle('modelRegistry:registerCandidate'"),
  '注册候选的 IPC handler 必须在');
assert.ok(preload.includes("ipcRenderer.invoke('modelRegistry:registerCandidate'"),
  'preload 必须把 registerCandidate 桥给渲染层——handler 在而桥不在，界面永远够不着（J38 的根因之一）');
assert.ok(preload.includes("ipcRenderer.invoke('modelRegistry:listTrainingReceipts'"),
  'preload 必须桥出训练收据清单：看不见收据就没有注册的起点');
ok();

assert.ok(monitor.includes('window.api.modelRegistry.registerCandidate'),
  '渲染层必须真的调用 registerCandidate（桥搭好了没人走，等于没搭）');
assert.ok(monitor.includes("'ml.registerCandidate':"),
  'ml.registerCandidate 必须注册进动作表');
assert.ok(monitor.includes('window.api.modelRegistry.listTrainingReceipts'),
  '模型治理面板必须读真实训练收据，不得另建一份平行列表');
ok();

// ── ③ 注册表为空时**更**要看得见入口（那正是要注册的时候）──────────────────
const [emptyFrom, emptyTo] = span(monitor, 'if (!rows.length) {', 'return; }');
const emptyBranch = monitor.slice(emptyFrom, emptyTo);
assert.ok(emptyBranch.includes('receiptsHtml'),
  '注册表为空的分支必须同样渲染训练收据区：空表恰恰是需要注册的时刻，'
  + '此前这里只有一句"完成训练收据后模型会在此处进入候选"——指了一条不存在的路');
ok();

// ── ④ 注册要的那条权限必须**授得出去**：授权路径认 training:<收据 id> 这个形态 ──────
const governance = read('src', 'services', 'governance-service.ts');
assert.ok(governance.includes('training:([1-9][0-9]*)'),
  'resolveResourceScope 必须认 training:<训练收据 id>：注册候选时模型还不存在，'
  + '被授权的对象是那份训练收据。只认注册表行 id 的后果是注册要的权限根本授不出去'
  + '（装机实测：管理员照着界面提示填 training:9，产品回「模型不存在」）');
const registerAssert = read('src', 'services', 'model-registry-service.ts');
assert.ok(registerAssert.includes('resource_id: `training:${evidence.job.id}`'),
  '注册闸断言的资源标识形态必须与授权路径认的形态一致——两边各写各的就是这次的缺陷');
ok();

// ── ④ 阻断原因必须是注册闸自己的原话，不是界面另编的措辞 ────────────────────
assert.ok(monitor.includes('row.blocked_reason'),
  '不可注册的收据必须把注册闸抛的那句话显示出来，否则使用者只看到一个不能点的按钮');
const service = read('src', 'services', 'model-registry-service.ts');
assert.ok(service.includes('blocked: string | null = null') && service.includes('this.verifyRun(row.id)'),
  '收据清单必须**现场跑一遍注册闸**取阻断原因，不得自己另写一套判断（两套判断迟早分家）');
ok();

console.log(`v67-j38-registration-reachability: ${passed}/9 passed`);
