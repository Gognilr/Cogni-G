'use strict';
/**
 * TC67-J7-J10-DATA-ONBOARDING
 * —— 族 4「数据接入的首次配置」：改档案不得作废映射、归属状态不得显示旧值、
 *    每类阻断都给得出下一步、本地标记不得冒充系统待办。
 *
 * ## 这道门守什么
 *
 * | 编号 | 现象 | 根因 |
 * |---|---|---|
 * | J10 | 改来源档案一个字段 ⇒ 该档案下**全部已发布映射立即失效**、全部位号回到未映射，且无任何提示 | 映射按 `(profile_id, profile_version, mapping_revision)` 建行，派生出的新版本 `current_mapping_revision` 初始为 0 |
 * | J9  | 发布映射版本后「旧映射待归属」仍显示「待归属」，而**库内数据完全正确** | 渲染层 legacy 列表缓存没有失效（`_ensureLegacy(false)`） |
 * | J8  | 每层阻断提示只说缺什么、不说去哪补 | 解除路径只覆盖了三类原因码，其余阻断码没有下一步 |
 * | J7  | 「已记录，等待管理员处理」承诺了系统待办，实现只是本进程 UI 标记 | 文案与实现语义不符 |
 *
 * ## 判据纪律（三条要害）
 *
 * 1. **J10 的「映射数不变」在小样本上几乎恒真**。所以夹具造 **29 条**已发布映射
 *    （与首客同量级），并在同一次运行里放一个**跟随量**：另一个档案 0 条映射、同样派生一次，
 *    必须仍是 0。A 恒 29 / B 恒 0 ⇒ 断言跟着真实数据走，不是一个常数。
 *
 * 2. **J9 的主判据必须落在用户可见的那一层**。这条缺陷的全部内容就是「数据对、显示旧」——
 *    库侧 14/14 已回填、`status=approved`、`current_mapping_revision=1` 在缺陷存在时**全都是对的**，
 *    断言库里等于把断言打在从来没坏过的那一层。所以判据读的是真渲染进程里的**列表 DOM 文本**。
 *
 * 3. **J8 的覆盖面从服务端枚举现算**，不比对手写清单：凡是会作为 `BLOCKED` 摆到用户面前的
 *    原因码，都必须有一条带**可点击下一步**的解除路径，且那个 action 必须真的注册过
 *    （按钮在 DOM 里却没有处理器 = 点了没反应）。换一句新文案门照样守得住，因为判据里
 *    没有任何中文串。
 *
 * 用法：npx electron --no-sandbox test/v67-j7-j10-data-onboarding.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}

const TAG_COUNT = 29; // 首客真机就是 29 条逐条建起来的映射

// ════════════════════════════════════════════════════════════════════════
// A 段 · J10：派生新版本必须继承映射（真库、真服务）
// ════════════════════════════════════════════════════════════════════════
function runJ10Checks(database, service, revisionService) {
  const db = database.getDatabase();
  const actor = { userId: 1, operatorName: '李工' };
  const svc = service;
  const processCode = 'needle_coke';

  // 夹具：29 个字段 + 图谱绑定（publishMappingRevision 会校验字段存在且绑图）
  const fieldCodes = [];
  const nodeId = 'j10-node';
  db.prepare("INSERT OR IGNORE INTO cp_graph_nodes (node_id, process_code, node_type, display_name) VALUES (?,?,'unit','J10 测试节点')")
    .run(nodeId, processCode);
  for (let i = 0; i < TAG_COUNT; i += 1) {
    const code = `j10_probe_${String(i).padStart(2, '0')}`;
    fieldCodes.push(code);
    db.prepare(`INSERT OR IGNORE INTO field_dictionary (field_code, field_name, field_category, process_code)
      VALUES (?, ?, 'process_metric', ?)`).run(code, `J10 探针 ${i}`, processCode);
    db.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, ?)').run(nodeId, code);
  }

  const profileBody = (regex) => ({
    source_system_code: 'J10DCS',
    source_system_name: 'J10 测试 DCS',
    process_code: processCode,
    file_name_regex: regex,
    adapter_kind: 'csv',
    layout: 'wide',
    header_row: 1,
    default_timezone: 'Asia/Shanghai',
    quality_code_convention: {},
    unit_convention: {},
  });
  const key = (p) => `${p}-${crypto.randomUUID()}`;

  /** 建一个 approved 档案；withMappings=true 时再发布 TAG_COUNT 条映射。 */
  function makeProfile(codePrefix, withMappings) {
    const draft = svc.saveDraft({
      idempotency_key: key(codePrefix),
      profile: { ...profileBody(`^${codePrefix}.*\\.csv$`), source_system_code: codePrefix.toUpperCase() },
    }, actor);
    svc.publish({
      idempotency_key: key(codePrefix),
      profile_id: draft.profile_id, version: draft.version, expected_revision: draft.revision,
    }, actor);
    if (!withMappings) return draft.profile_id;
    const mappings = fieldCodes.map((code, i) => ({ raw_tag: `TAG-${codePrefix}-${i}`, field_code: code }));
    // 走**真的**发布链：预览影响 → 拿影响范围 hash → 带审批理由发布。
    // 这一步不能简化成"不接治理 sink"，否则 A6（继承不得伪造审批）就成了自证。
    const preview = revisionService.previewRevisionImpact({
      profile_id: draft.profile_id,
      profile_version: draft.version,
      expected_mapping_revision: 0,
      proposed_mappings: mappings,
    });
    svc.publishMappingRevision({
      idempotency_key: key(codePrefix),
      profile_id: draft.profile_id,
      profile_version: draft.version,
      process_code: processCode,
      expected_mapping_revision: 0,
      mappings,
      governance: {
        change_summary: '夹具：首次发布 29 条映射',
        approval_reason: '夹具：用于 J10 派生继承判据',
        expected_impact_scope_sha256: preview.impact_scope_sha256,
      },
    }, actor);
    return draft.profile_id;
  }

  /** 只改一个字段（文件名规则）后派生新版本并发布，返回新版本号。 */
  function deriveAndPublish(profileId, codePrefix) {
    const approved = db.prepare(
      "SELECT version, revision FROM source_profiles WHERE profile_id=? AND status='approved'",
    ).get(profileId);
    const derived = svc.saveDraft({
      idempotency_key: key(`${codePrefix}-rev`),
      profile_id: profileId,
      base_version: approved.version,
      expected_revision: approved.revision,
      profile: {
        ...profileBody(`^${codePrefix}-v2.*\\.csv$`), // 只改这一个字段
        source_system_code: codePrefix.toUpperCase(),
      },
    }, actor);
    svc.publish({
      idempotency_key: key(`${codePrefix}-pub`),
      profile_id: profileId, version: derived.version, expected_revision: derived.revision,
    }, actor);
    return { baseVersion: approved.version, newVersion: derived.version, derived };
  }

  const rawTags = fieldCodes.map((_, i) => `TAG-j10a-${i}`);
  const profileA = makeProfile('j10a', true);
  const profileB = makeProfile('j10b', false);

  // A0：派生**之前**必须确实有 29 条。没有这条前置，「派生后仍是 29」在数一个不存在的东西。
  const beforePlan = svc.resolveExactMappings({
    profile_id: profileA,
    profile_version: db.prepare("SELECT version FROM source_profiles WHERE profile_id=? AND status='approved'").get(profileA).version,
    process_code: processCode,
    raw_tags: rawTags,
  });
  check(`A0 前置：派生前确实有 ${TAG_COUNT} 条已发布映射（否则整段 A 是恒真）`, () => {
    assert.strictEqual(beforePlan.matched.length, TAG_COUNT, `派生前只匹配到 ${beforePlan.matched.length} 条`);
    assert.ok(beforePlan.mapping_revision > 0, '派生前 mapping_revision 就是 0，夹具没建起来');
  });

  const derivedA = deriveAndPublish(profileA, 'j10a');
  const derivedB = deriveAndPublish(profileB, 'j10b');

  check('A1 派生出的确实是**新版本**，且旧版本已停用（证明走的是那条会炸的路）', () => {
    assert.strictEqual(derivedA.newVersion, derivedA.baseVersion + 1, '版本号没有递增');
    const prior = db.prepare('SELECT status FROM source_profiles WHERE profile_id=? AND version=?')
      .get(profileA, derivedA.baseVersion);
    assert.strictEqual(prior.status, 'disabled', '旧版本没有被停用——那不是派生，是原地改');
  });

  const afterPlan = svc.resolveExactMappings({
    profile_id: profileA, profile_version: derivedA.newVersion,
    process_code: processCode, raw_tags: rawTags,
  });
  check(`A2 改一个字段后，已发布映射数必须不变（${TAG_COUNT} → ${TAG_COUNT}）`, () => {
    assert.strictEqual(afterPlan.matched.length, TAG_COUNT,
      `派生后只剩 ${afterPlan.matched.length} 条——用户逐条建起来的映射被一次改档作废了`);
    assert.strictEqual(afterPlan.unmapped_raw_tags.length, 0,
      `有 ${afterPlan.unmapped_raw_tags.length} 个位号回到了未映射`);
    assert.ok(afterPlan.mapping_revision > 0, '新版本 current_mapping_revision 仍是 0');
  });

  check('A3 跟随量对照：没有映射的档案派生后仍是 0（证明 A2 不是在数一个常数）', () => {
    const planB = svc.resolveExactMappings({
      profile_id: profileB, profile_version: derivedB.newVersion,
      process_code: processCode, raw_tags: ['TAG-j10b-0'],
    });
    assert.strictEqual(planB.matched.length, 0, '本来没有映射的档案派生后凭空出现了映射');
  });

  check('A4 位号归属状态不得回退（旧映射列表里不得重新出现待归属）', () => {
    const legacy = svc.listLegacyExactMappings();
    const pending = legacy.filter(row => row.assignment_status === 'PENDING_ASSIGNMENT');
    assert.strictEqual(pending.length, 0, `派生后有 ${pending.length} 条位号回到「待归属」`);
    const wrongVersion = legacy.filter(row => row.assigned_profile_id === profileA
      && row.assigned_profile_version !== derivedA.newVersion);
    assert.strictEqual(wrongVersion.length, 0, '归属仍指向旧版本，界面上看到的是停用档案');
  });

  check('A5 继承结果必须留痕（现场要能分清「继承来的」和「有人重建了一遍」）', () => {
    assert.strictEqual(derivedA.derived.carried_mapping_count, TAG_COUNT, '返回体没有告知继承条数');
    assert.strictEqual(derivedA.derived.carried_from_version, derivedA.baseVersion, '返回体没有告知继承自哪个版本');
    const audit = db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_code='SOURCE_PROFILE_DRAFT_SAVED' ORDER BY id DESC LIMIT 20`).all()
      .map(row => JSON.parse(row.detail_json || '{}'))
      .find(detail => detail.profile_id === profileA && detail.version === derivedA.newVersion);
    assert.ok(audit, '派生没有留下审计');
    assert.strictEqual(audit.carried_mapping_count, TAG_COUNT, '审计没记继承条数');
    assert.strictEqual(audit.derived_from_version, derivedA.baseVersion, '审计没记继承来源版本');
  });

  check('A6 继承不得伪造一次审批（治理记录是事件，不能复制）', () => {
    const governed = db.prepare(
      'SELECT COUNT(*) AS n FROM source_mapping_revision_governance WHERE profile_id=? AND profile_version=?',
    ).get(profileA, derivedA.newVersion);
    assert.strictEqual(Number(governed.n), 0,
      '新版本上出现了治理记录——那等于伪造了一次从未发生的审批');
  });
}

// ════════════════════════════════════════════════════════════════════════
// B 段 · J9：归属状态必须落在用户可见的那一层
// ════════════════════════════════════════════════════════════════════════
async function runJ9DomChecks(win) {
  // 桩掉 IPC 边界（它是输入条件，不是被测对象），驱动**真的** src.switchSection。
  const prepare = `(() => {
    window.__j9 = { status: 'PENDING_ASSIGNMENT', calls: 0 };
    window.currentUserInfo = { id: 1, username: 'admin', display_name: '李工', role: 'admin' };
    const row = () => ({
      legacy_mapping_id: 1, tag_name: 'TI-1001', field_code: 'j9_probe', scale_factor: 1,
      offset_value: 0, enabled: true,
      assigned_profile_id: window.__j9.status === 'ASSIGNED' ? 'p-1' : null,
      assigned_profile_version: window.__j9.status === 'ASSIGNED' ? 2 : null,
      assigned_process_code: window.__j9.status === 'ASSIGNED' ? 'needle_coke' : null,
      assigned_mapping_revision: window.__j9.status === 'ASSIGNED' ? 1 : null,
      assignment_status: window.__j9.status,
    });
    window.api = window.api || {};
    window.api.sourceProfile = {
      list: async () => ({ ok: true, data: [] }),
      listLegacyExactMappings: async () => { window.__j9.calls += 1; return { ok: true, data: [row()] }; },
    };
    window.api.process = window.api.process || { list: async () => ({ ok: true, data: [] }) };
    const host = document.createElement('div');
    host.id = 'j9Host';
    document.body.appendChild(host);
    return true;
  })()`;
  await win.webContents.executeJavaScript(prepare);
  // 真的把配置台挂起来——只调 switchSection 而不渲染，_paint 会因为没有容器直接返回，
  // 那样读到的 DOM 是空的，B 段就变成了"什么都没看见 = 通过"。
  await win.webContents.executeJavaScript(
    "window.GwSourceOnboarding.render(document.getElementById('j9Host'), {})",
  );
  await new Promise((r) => setTimeout(r, 500));

  // 走**真的**动作注册表（`window._gwActionRegistry` 是仓库既有的测试入口，不是我为本门加的后门）。
  const readLegacyText = async () => {
    await win.webContents.executeJavaScript(
      "window._gwActionRegistry['src.switchSection']('legacy')",
    ).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    // ⚠ 只读**表格区**，不读整个容器：左侧导航项本身就叫「旧映射待归属」，
    // 把它算进来的话「不得再出现待归属」永远不成立——判据会红在一个与缺陷无关的地方。
    return win.webContents.executeJavaScript(
      "(document.querySelector('#j9Host table') || { innerText: '' }).innerText",
    );
  };

  const first = await readLegacyText();
  await checkAsync('B1 对照：归属状态确实会以「待归属」出现在列表 DOM 里（否则 B2 无牙）', async () => {
    assert.ok(first.includes('待归属'), `列表 DOM 里没有「待归属」字样：${first.slice(0, 200)}`);
  });

  await win.webContents.executeJavaScript("window.__j9.status = 'ASSIGNED'; true");
  const second = await readLegacyText();
  await checkAsync('B2 归属成功后，列表 DOM 必须显示「已归属」（数据对、显示旧 = 没修好）', async () => {
    assert.ok(second.includes('已归属'),
      '库里已归属，界面仍显示旧值——用户无法确认这批映射到底归属成功没有');
    assert.ok(!second.includes('待归属'), '列表里仍留着「待归属」');
  });

  await checkAsync('B3 每次进入该区都重新取数（不靠「谁记得失效缓存」）', async () => {
    const calls = await win.webContents.executeJavaScript('window.__j9.calls');
    assert.ok(calls >= 2, `只取了 ${calls} 次数——说明列表仍吃缓存，换个入口改了归属照样显示旧值`);
  });
}

// ════════════════════════════════════════════════════════════════════════
// C 段 · J8：每类阻断都给得出可点击的下一步
// ════════════════════════════════════════════════════════════════════════
function runJ8Checks() {
  const panel = fs.readFileSync(
    path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf-8');
  const svcSrc = fs.readFileSync(
    path.join(root, 'src', 'services', 'automatic-mapping-decision-service.ts'), 'utf-8');
  const gateway = fs.readFileSync(
    path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf-8');

  // 原因码取值域**从服务端现算**：reasonMessage 里那张 Record 就是唯一事实来源。
  const messagesBlock = /const messages: Record<AutomaticMappingReasonCode, string> = \{([\s\S]*?)\n  \};/.exec(svcSrc);
  const allCodes = messagesBlock
    ? [...messagesBlock[1].matchAll(/^\s{4}([A-Z_]{4,}):/gm)].map(m => m[1])
    : [];
  // 这几个是 AUTO_APPLY / NEEDS_CONFIRMATION / IGNORED 的结论，不会作为阻断摆到用户面前。
  // V6.8 B3 补：PROCESS_FIELD_RANKED_CANDIDATE（待确认的排序候选）与 IGNORED_BY_OPERATOR（操作员已忽略）也不是阻断。
  // 白名单是手写的，所以下面 C0b 另行证明它们在服务端从不经由 blockedDecision 发出——防止白名单被拿来掩盖真阻断码。
  const NON_BLOCKING = new Set(['APPROVED_PROFILE_EXACT', 'APPROVED_TEMPLATE_EXACT', 'NAME_OR_ALIAS_CANDIDATE',
    'PROCESS_FIELD_RANKED_CANDIDATE', 'IGNORED_BY_OPERATOR',
    // V6.9 I2：位号表登记的唯一候选（预先填好、待一次确认），不是阻断；位号表冲突 TAG_LIST_CONFLICT 仍是阻断、须有解除路径
    'TAG_LIST_CANDIDATE']);
  const blockingCodes = allCodes.filter(code => !NON_BLOCKING.has(code));

  check('C0b 非阻断白名单里的码在服务端从不经由 blockedDecision 发出（白名单不能掩盖真阻断码）', () => {
    const blockedCalls = [...svcSrc.matchAll(/blockedDecision\(\s*[^,]+,\s*[^,]+,\s*'([A-Z_]+)'/g)].map(m => m[1]);
    assert.ok(blockedCalls.length >= 5, `应能从服务端抓到现有阻断调用（抓到 ${blockedCalls.length} 处）——抓不到说明本断言已恒真`);
    const leaked = blockedCalls.filter(code => NON_BLOCKING.has(code));
    assert.deepStrictEqual(leaked, [], `这些码被当成阻断码使用却在非阻断白名单里：${leaked.join('、')}`);
  });

  check('C0 前置：能从服务端现算出阻断原因码取值域（算不出来说明扫描口径失效）', () => {
    assert.ok(allCodes.length >= 10, `只扫到 ${allCodes.length} 个原因码`);
    assert.ok(blockingCodes.length >= 7, `只扫到 ${blockingCodes.length} 个阻断类原因码`);
  });

  const remedyAt = panel.indexOf('function _remedyHtml');
  const remedyBody = remedyAt > 0 ? panel.slice(remedyAt, panel.indexOf('\n  function ', remedyAt + 10)) : '';
  check('C1 每一个会阻断的原因码都必须有解除路径（覆盖面从服务端枚举现算）', () => {
    assert.ok(remedyBody.length > 0, '找不到 _remedyHtml——扫描口径失效了');
    // ⚠ 判据不能只问「这个码的名字出现过没有」：`if (false && codes.X)` 里名字照样出现，
    // 路径却永远不产出。本门第一版就是这么写的，反例 4 当场把它照绿了。
    // 所以要求三件事同时成立：该码有自己的分支、分支条件**只由 codes.X 用 || 连起来**
    // （没有别的项能把它整条关掉）、分支体里确实 items.push 出一条路径。
    const blocks = [...remedyBody.matchAll(/if \(([^)]*codes\.[A-Z_]{4,}[^)]*)\) \{([\s\S]*?)\n    \}/g)]
      .map(m => ({ cond: m[1].trim(), body: m[2] }));
    const SAFE_COND = /^codes\.[A-Z_]{4,}(?:\s*\|\|\s*codes\.[A-Z_]{4,})*$/;
    const missing = [];
    for (const code of blockingCodes) {
      const block = blocks.find(b => new RegExp(`\\bcodes\\.${code}\\b`).test(b.cond));
      if (!block) { missing.push(`${code}（没有分支）`); continue; }
      if (!SAFE_COND.test(block.cond)) { missing.push(`${code}（分支条件被别的项关掉了：${block.cond}）`); continue; }
      if (!/items\.push\(/.test(block.body)) missing.push(`${code}（分支里没有产出路径）`);
    }
    assert.deepStrictEqual(missing, [],
      `这些阻断码没有下一步，用户只会被告知缺什么、不知道去哪补：${missing.join('；')}`);
  });

  check('C2 每条解除路径都必须给得出可点击的入口（tab 跳转或已注册的 action）', () => {
    const items = [...remedyBody.matchAll(/items\.push\(\{([\s\S]*?)\}\);/g)].map(m => m[1]);
    assert.ok(items.length >= 7, `只扫到 ${items.length} 条解除路径`);
    const registered = new Set(
      [...panel.matchAll(/'(op\.[A-Za-z0-9_]+)':\s*function/g)].map(m => m[1]),
    );
    for (const item of items) {
      const action = /action:\s*'([^']+)'/.exec(item);
      const tab = /tab:\s*'([^']+)'/.exec(item);
      assert.ok(action || tab, `有解除路径既没有 tab 也没有 action：${item.slice(0, 80)}`);
      if (action) {
        assert.ok(registered.has(action[1]),
          `解除路径的 action「${action[1]}」没有注册——按钮在 DOM 里、能聚焦，就是点不动`);
      }
    }
  });

  check('C3 唯一入口不得默认收起（切到非基础 tab 必须自动展开高级工具）', () => {
    const fn = /window\.dgSwitchTab = function \(key\) \{([\s\S]*?)\n\};/.exec(gateway);
    assert.ok(fn, '定位不到 dgSwitchTab');
    assert.ok(/_dgAdvancedMode = true/.test(fn[1]), '切到高级 tab 不展开高级工具，入口仍藏着');
    assert.ok(/DG_BASIC_TABS\.indexOf\(key\) === -1/.test(fn[1]),
      '展开判据写死了某个 tab 名——新增高级 tab 时会重新藏起来');
  });
}

// ════════════════════════════════════════════════════════════════════════
// D 段 · J7：本地标记不得冒充系统待办
// ════════════════════════════════════════════════════════════════════════
function runJ7Checks() {
  const panel = fs.readFileSync(
    path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf-8');

  // 按**形态**扫一组词，不扫某一句话：K3 那道门比对的是完整的
  // 「已记录，等待管理员处理」，而只要把句子改一个字（比如「已记录，需要管理员…」）就绕过去了。
  const SYSTEM_DONE_SHAPES = [
    /已记录[，,、]/, /已受理/, /已提交(?!给)/, /等待管理员处理/, /等待处理/, /已生成待办/, /工单已/,
  ];
  // ⚠ 锚点必须落在**动作注册表**里那两条，不是渲染处的 gwAction('op.escalate', …)：
  // 渲染处与注册表之间还夹着一个 gwAction('op.startOver')，按它切片会把被测的两条 toast
  // 整个切在范围之外——判据于是变成"在一段不含目标的文本里找不到目标"，恒真。
  const escalateAt = panel.indexOf("'op.escalate': function");
  const escalateBlock = escalateAt > 0
    ? panel.slice(escalateAt, panel.indexOf("'op.startOver': function", escalateAt))
    : '';

  check('D0 前置：能定位本地标记那两条路径（定位不到本段全是恒真）', () => {
    assert.ok(escalateBlock.length > 0, '找不到 op.escalate / op.escalateFacts');
    assert.ok(/op\.escalateFacts/.test(escalateBlock), 'op.escalateFacts 不在同一段里，判据范围不对');
  });

  check('D1 本地标记路径不得出现「系统完成态」措辞（按形态扫，不扫某一句话）', () => {
    const hits = SYSTEM_DONE_SHAPES.filter(shape => shape.test(escalateBlock)).map(String);
    assert.deepStrictEqual(hits, [],
      `命中系统完成态措辞 ${hits.join(' / ')}——该标记只活在本次会话、不写库、`
      + '管理员侧永远收不到，说成这样用户会合理推断系统已经生成待办');
  });

  check('D2 必须如实说出本地性与下一步（否则只是把话删了，没说清楚）', () => {
    assert.ok(/仅本次会话|不会生成系统待办/.test(escalateBlock), '没有说清这个标记只是本地的');
    assert.ok(/请联系管理员/.test(escalateBlock), '没有给出下一步该找谁');
  });

  check('D3 对照：这组形态确实抓得住原来那句话（证明 D1 不是恒真）', () => {
    const original = "showToast(t('已记录，需要管理员在高级数据工具中处理后再重新导入本文件。'), 'info');";
    const hit = SYSTEM_DONE_SHAPES.some(shape => shape.test(original));
    assert.ok(hit, '这组形态连修复前那句话都抓不住，D1 是恒真的');
  });
}

app.whenReady().then(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j7j10-'));
  let win = null;
  try {
    delete process.env.COGNIG_RUNTIME_MODE;
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(tmpDir, 'j7j10.db'));
    // 与 ipc/source-profile.ts 同样的装配方式（审计写真表、治理仓储接线），
    // 不另造一套简化版——简化版会把"治理记录不得被复制"这类判据变成自证。
    const { SourceProfileService } = require(path.join(root, 'dist', 'services', 'source-profile-service'));
    const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const rawDb = database.getDatabase();
    const sourceProfileService = new SourceProfileService(rawDb, {
      write(event) {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    }, new MappingRevisionRepository(rawDb));

    const { MappingRevisionService } = require(path.join(root, 'dist', 'services', 'mapping-revision-service'));
    const revisionService = new MappingRevisionService(new MappingRevisionRepository(rawDb), {
      write(event) {
        auditRepository.writeAuditLog({
          action_code: event.actionCode,
          action_target_type: event.targetType,
          action_target_uuid: event.targetId,
          operator_name: event.actor.operatorName,
          detail_json: JSON.stringify(event.detail),
        });
      },
    });

    runJ10Checks(database, sourceProfileService, revisionService);
    runJ8Checks();
    runJ7Checks();

    win = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: false, offscreen: true },
    });
    await win.loadFile(path.join(root, 'src', 'renderer', 'index.html'));
    await new Promise((r) => setTimeout(r, 500));
    const ready = await win.webContents.executeJavaScript(
      "({ registry: typeof window._gwActionRegistry, section: typeof (window._gwActionRegistry||{})['src.switchSection'] })",
    );
    check('B0 前置：真渲染进程里注册了 src.switchSection（不在则 B 段全是恒真）', () => {
      assert.strictEqual(ready.registry, 'object', 'window._gwActionRegistry 不在');
      assert.strictEqual(ready.section, 'function', 'src.switchSection 没有注册');
    });
    if (ready.section === 'function') await runJ9DomChecks(win);

    console.log(`[TC67-J7-J10-DATA-ONBOARDING] 通过 ${passed.length} 项`);
    passed.forEach((name) => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J7-J10-DATA-ONBOARDING] 失败 ${failed.length} 项`);
      failed.forEach((msg) => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J7-J10-DATA-ONBOARDING] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { if (win) win.destroy(); } catch (e) { /* ignore */ }
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(failed.length ? 1 : 0);
  }
});
