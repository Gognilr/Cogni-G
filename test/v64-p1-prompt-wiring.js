'use strict';
/**
 * TC64-PROMPT-WIRING —— V6.4 P1：提示词链路接线
 *
 * 五项缺陷的共同点是"块建好了但没接上"，所以这门守的是**接线关系**，不是文本内容：
 *
 *   ① 占位符双向闭合。只断言"模板引用的键都存在"会漏掉本项最贵的那条缺陷——
 *      RAG 双块每次云端调用都真去检索，结果却没有任何模板引用它，检索完即丢。
 *      **反向断言（每个上下文键都必须被引用）才是抓住它的那一条**；换成硬编码键名
 *      清单则等于没修，日后再加一个孤儿块照样绿。
 *   ② 正式渲染与预览渲染各断言一次无 `{{}}` 残留。既有 test/verify-prompt-placeholders.js
 *      只测正式路径、且失败仍 exit 0，预览残留在它眼皮底下活了很久。
 *   ③ system 侧 C5 契约与 user 侧模板 schema 不得互相矛盾。C5 指令是**全局**下发的，
 *      所以它枚举的根字段必须是所有模板都有的字段——这条能力表述比"不许提
 *      diagnostic_findings"更准确，也不会在合法重构时误红。
 *   ④ few-shot 分路径：判据是云端渲染结果里没有块标记，不是"代码里有个 if"。
 *   ⑤ createVersion 的输入校验用真实调用取反例；鉴权部分是静态锚，边界见文件末注释。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

/**
 * 从 TS 源码里抽出某个类方法**顶层** `return { ... }` 字面量的键名。
 * 两个坑都踩过：①方法体内的箭头函数也有 `return {`（`mapBound` 返回 `{v, drop}`），
 * 按"方法名之后第一个 return"找会抓到它；顶层 return 在类方法里缩进恰为 4 空格，据此定位。
 * ②键所在行常以 `key: JSON.stringify({` 开头，行尾括号深度不为 0，
 * 按行尾深度判断会把这些键整片漏掉——必须用**行首**深度。
 */
function returnedObjectKeys(source, methodName) {
  const at = source.indexOf(methodName);
  assert.ok(at >= 0, `源码中找不到 ${methodName}`);
  const m = /\n {4}return \{/.exec(source.slice(at));
  assert.ok(m, `${methodName} 中找不到缩进 4 空格的顶层 return {`);
  const retAt = at + m.index + m[0].length - 1;   // 指向 '{'
  let depth = 0;
  let end = -1;
  for (let i = retAt; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > 0, `${methodName} 的 return 对象没有闭合`);
  const body = source.slice(retAt + 1, end);
  const keys = new Set();
  const takeKey = (line, depthAtStart) => {
    if (depthAtStart !== 0) return;
    const k = /^\s*([a-z_][a-z0-9_]*)\s*:/i.exec(line);
    if (k) keys.add(k[1]);
  };
  let d = 0;
  let lineStart = 0;
  let depthAtLineStart = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\n') {
      takeKey(body.slice(lineStart, i), depthAtLineStart);
      lineStart = i + 1;
      depthAtLineStart = d;
      continue;
    }
    if (c === '{' || c === '[' || c === '(') d++;
    else if (c === '}' || c === ']' || c === ')') d--;
  }
  takeKey(body.slice(lineStart), depthAtLineStart);
  return keys;
}

/**
 * 剥掉 TS 注释。③ 断言的是"**实际下发给模型的指令文本**里有没有矛盾"，
 * 而修复时通常要在注释里复述被改掉的原文（说明为什么改），不剥注释会把说明当违规抓。
 * 只剥整行 `//` 与 `/* *\/` 块，够用且不会误伤 URL 之类的行内内容。
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function placeholdersIn(text) {
  return new Set([...text.matchAll(/\{\{([a-z_][a-z0-9_]*)\}\}/gi)].map(m => m[1]));
}

function makeTaskDetail() {
  return {
    task: {
      id: 900001,
      task_code: 'AT-TC64-P1',
      task_name: '接线门探针任务',
      task_type: 'target_achievement',
      target_summary: '把成品纯度提到 99%',
      constraint_summary: '不得超过塔顶温度上限',
      confidentiality_level: 'normal',
      outbound_permission: 1,
      process_code: null,
      expert_note: '',
    },
    raw_materials: [{ material_type_name: '原料A', material_type_code: 'RM001', material_batch_code: 'B1' }],
    raw_material_metrics: [{ field_name: '硫含量', field_code: 'rm_s', value_number: 1.2, unit: '%', is_external_send: 1 }],
    process_metric_values: [{
      field_name: '塔顶温度', field_code: 'c101_top_temp', setpoint_value: 120, actual_value: 118.5,
      average_value: 119, max_value: 122, min_value: 117, unit: '℃', is_external_send: 1,
    }],
    stage_result_values: [{ result_name: '阶段收率', result_code: 'SR001', current_value_number: 92.3, target_value_number: 95, deviation_value: -2.7, unit: '%' }],
    product_result_values: [{ field_name: '成品纯度', field_code: 'prod_purity', current_value_number: 98.2, target_value_number: 99, unit: '%' }],
    device_areas: [],
    process_stages: [],
    process_units: [],
  };
}

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
  initializeSeedData();
  const db = database.getDatabase();

  const { promptRenderingService } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));
  const { promptTemplateRepository } = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository'));

  const renderSrc = read('src', 'services', 'prompt-rendering-service.ts');
  const seedSrc = read('src', 'services', 'seed-data.ts');
  const c5Src = stripComments(read('src', 'services', 'outbound', 'c5-outbound-gate.ts'));
  const ipcSrc = read('src', 'main', 'ipc', 'prompt.ts');

  // 出厂模板的全部占位符（从数据库读，而不是从源码正则——库里才是渲染时真正吃到的东西）
  const seedVersions = db.prepare(
    "SELECT template_code, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, extra_prompt FROM prompt_template_versions WHERE is_system_seed = 1"
  ).all();
  assert.ok(seedVersions.length > 0, '内存库里没有种子模板版本，夹具本身有问题');
  const templatePlaceholders = new Set();
  for (const v of seedVersions) {
    for (const seg of ['role_prompt', 'task_prompt', 'data_prompt', 'reasoning_prompt', 'output_prompt', 'extra_prompt']) {
      if (v[seg]) placeholdersIn(v[seg]).forEach(p => templatePlaceholders.add(p));
    }
  }

  // ── ① 占位符双向闭合 ────────────────────────────────────────────────────
  const renderKeys = returnedObjectKeys(renderSrc, 'private buildRenderContext');
  const previewKeys = returnedObjectKeys(renderSrc, 'private buildPreviewContext');

  check('①a 模板引用的每个占位符，正式渲染上下文都必须提供', () => {
    const missing = [...templatePlaceholders].filter(p => !renderKeys.has(p));
    assert.deepStrictEqual(missing, [], `模板引用了 buildRenderContext 不提供的键：${missing.join('、')}`);
  });

  check('①b 正式渲染上下文提供的每个键，都必须至少被一个出厂模板引用', () => {
    const orphans = [...renderKeys].filter(k => !templatePlaceholders.has(k));
    assert.deepStrictEqual(orphans, [],
      `孤儿上下文键（建了、算了、甚至真去检索了，但没有任何模板引用它）：${orphans.join('、')}`);
  });

  check('①c 预览上下文必须覆盖模板引用的全部占位符', () => {
    const missing = [...templatePlaceholders].filter(p => !previewKeys.has(p));
    assert.deepStrictEqual(missing, [], `预览上下文缺键，预览页会直接显示原文占位符：${missing.join('、')}`);
  });

  check('①d 白名单常量、正式渲染、预览渲染三方键集合必须完全一致', () => {
    const { PROMPT_PLACEHOLDER_KEYS } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));
    const declared = [...PROMPT_PLACEHOLDER_KEYS].sort();
    assert.deepStrictEqual([...renderKeys].sort(), declared,
      '正式渲染上下文与白名单常量不一致：多出的键会变成孤儿块，少的键会让模板渲染出原文占位符');
    assert.deepStrictEqual([...previewKeys].sort(), declared,
      '预览渲染上下文与白名单常量不一致：预览页会显示 {{原文}}');
  });

  // ── ② 两条渲染路径都不得残留占位符 ──────────────────────────────────────
  const detail = makeTaskDetail();
  db.prepare(`INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_source, creator_name, target_summary)
    VALUES (?,?,?,?,'manual','P1 fixture',?)`).run(detail.task.id, detail.task.task_code, detail.task.task_name, detail.task.task_type, detail.task.target_summary);
  const targetVersion = promptTemplateRepository.getPromptTemplateVersionDetail('target_achievement', 'v1');
  assert.ok(targetVersion, '取不到 target_achievement v1');

  check('②a 正式渲染（本地路径）无 {{}} 残留', () => {
    const out = promptRenderingService.renderTemplate(targetVersion, detail);
    const left = [...placeholdersIn(out.rendered_text)];
    assert.deepStrictEqual(left, [], `残留占位符：${left.join('、')}`);
  });

  check('②b 预览渲染无 {{}} 残留', () => {
    for (const v of seedVersions) {
      const full = promptTemplateRepository.getPromptTemplateVersionDetail(v.template_code, 'v1');
      const text = promptRenderingService.renderPreview(full, full.task_type || 'target_achievement');
      const left = [...placeholdersIn(text)];
      assert.deepStrictEqual(left, [], `${v.template_code} 预览残留：${left.join('、')}`);
    }
  });

  // ── ③ system 侧 C5 契约不得与 user 侧模板 schema 矛盾 ────────────────────
  check('③a C5 全局响应契约枚举的根字段，必须在每一个出厂模板的输出段中都存在', () => {
    const m = /根对象必须包含\s*([^。'`]+)/.exec(c5Src);
    if (!m) { return; }  // 不再枚举根字段是允许的收敛方式，本条自动成立
    const fields = m[1].split(/[、,，\s]+/).map(s => s.trim()).filter(s => /^[a-z][a-z0-9_]+$/.test(s));
    assert.ok(fields.length > 0, '匹配到枚举句却解析不出字段名，断言本身失效了');
    for (const f of fields) {
      const absent = seedVersions.filter(v => !(v.output_prompt || '').includes(`"${f}"`)).map(v => v.template_code);
      assert.deepStrictEqual(absent, [],
        `C5 是全局 system 指令，却要求根字段 ${f}，而这些模板的输出契约里没有它：${absent.join('、')}`);
    }
  });

  check('③b 提示词不得指示模型写入 schema 中不存在的字段名', () => {
    const schemaKeys = new Set();
    for (const v of seedVersions) {
      for (const mm of (v.output_prompt || '').matchAll(/"([a-z][a-z0-9_]*)"\s*:/g)) schemaKeys.add(mm[1]);
    }
    assert.ok(schemaKeys.size > 5, '没解析出输出契约的键，断言失效');
    // 历史上出现过的三个"指路到不存在字段"的写法
    const suspects = ['evidence_missing', 'reasoning'];
    const instructionText = c5Src + seedVersions.map(v => v.output_prompt || '').join('\n');
    for (const s of suspects) {
      if (!new RegExp(`\\b${s}\\b`).test(instructionText)) continue;
      assert.ok(schemaKeys.has(s),
        `指令里让模型写 ${s}，但没有任何输出契约把它定义为字段——模型要么忽略要么编造`);
    }
  });

  // ── ③c 去重后，就近约束与 system 层纪律都必须还在 ────────────────────────
  // P1 收尾把散落七处的"不违反硬约束"重复陈述收敛掉了。删减的风险是删过头：
  // 真正有效的不是模板里的静态套话，而是**紧贴具体界值/槽位的那句**（模型看到
  // "[120,200]" 的同时就看到越界后果）和 system 层的全局纪律。这三处若被后人
  // 顺手"一起精简掉"，约束就只剩数字没有后果了——本条守的正是它们的存在。
  check('③c 两个动态约束块必须各自携带就近后果说明，system 层纪律必须仍在', () => {
    // 必须打在**正式渲染**上：预览用的是静态占位文本，验它等于没验真正外发的那条路径。
    // 因此先给夹具落一条真实工业极值 + 安全范围，逼出真正的动态约束块。
    db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled)
                VALUES ('c101_top_temp','塔顶温度',100,200,'℃',1)`).run();
    const out = promptRenderingService.renderTemplate(targetVersion, detail);

    assert.ok(/硬约束优先于优化目标/.test(out.system_text),
      'system 层的硬约束优先级纪律不见了');

    // 分块断言：两个块共用一个 /拒绝或剔除/ 的话，删掉其中一个的后果说明不会被发现。
    const BLOCKS = [
      ['候选值安全槽位', '【候选值安全槽位'],
      ['物理安全约束', '【系统安全约束指令'],
    ];
    for (const [label, marker] of BLOCKS) {
      const at = out.user_text.indexOf(marker);
      assert.ok(at >= 0,
        `插入工业极值后仍未生成「${label}」块——夹具没逼出动态路径，本条断言会退化成摆设`);
      // 块体 = 从标记到下一个空行分隔的段落末尾
      const body = out.user_text.slice(at, at + 1200);
      assert.ok(/拒绝或剔除/.test(body),
        `「${label}」块只剩界值、没有越界后果说明——数字没有后果等于没有约束`);
    }
    assert.ok(/\[100, 200\]|\[100,200\]/.test(out.user_text),
      '候选槽位块里没有具体界值，说明取到的不是真实极值');
  });

  // ── ④ few-shot 只走本地路径 ─────────────────────────────────────────────
  const FEWSHOT_MARK = 'Few-Shot 参考示例';
  check('④ 云端渲染不得注入 few-shot 块（本地渲染不受影响）', () => {
    const cloudBoundCtx = { transform: (_fc, raw) => raw };
    const cloud = promptRenderingService.renderTemplate(targetVersion, detail, undefined, undefined, cloudBoundCtx);
    assert.ok(!cloud.rendered_text.includes(FEWSHOT_MARK),
      '云端路径注入了 few-shot 块：语料按各自 taskId 脱敏，坐标系与本次不同，且白烧 token');
  });

  // ── ⑤ createVersion 输入校验 ────────────────────────────────────────────
  const { promptManagementService } = require(path.join(root, 'dist', 'services', 'prompt-management-service'));
  const baseVersion = {
    template_code: 'target_achievement',
    role_prompt: '探针', task_prompt: '探针', data_prompt: '探针',
    reasoning_prompt: '探针', output_prompt: targetVersion.output_prompt,
    created_by: 'tc64-p1',
  };
  const countVersions = () => db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE template_code='target_achievement'").get().c;

  check('⑤a 超长提示词段必须被拒，且不落库', () => {
    const before = countVersions();
    assert.throws(
      () => promptManagementService.createVersion({ ...baseVersion, task_prompt: 'x'.repeat(200000) }),
      /超出|长度|上限/,
      '任意长度的模板段可以直接写库',
    );
    assert.strictEqual(countVersions(), before, '被拒之后不得留下半条记录');
  });

  check('⑤b 未知占位符必须被拒（否则渲染时原文外发给模型）', () => {
    const before = countVersions();
    assert.throws(
      () => promptManagementService.createVersion({ ...baseVersion, task_prompt: '参考 {{not_a_real_key}} 分析' }),
      /占位符/,
      '未知占位符会原样进入出境文本',
    );
    assert.strictEqual(countVersions(), before, '被拒之后不得留下半条记录');
  });

  check('⑤c 合法版本仍然能正常创建（校验不得误伤正常路径）', () => {
    const before = countVersions();
    const created = promptManagementService.createVersion({ ...baseVersion, task_prompt: '基于 {{task}} 分析' });
    assert.ok(created && created.version_no, '合法输入被误拒');
    assert.strictEqual(countVersions(), before + 1);
  });

  check('⑤d createVersion 的 IPC 入口必须鉴权', () => {
    const handler = /ipcMain\.handle\('prompt:createVersion'[\s\S]*?\n  \}\);/.exec(ipcSrc);
    assert.ok(handler, '找不到 prompt:createVersion handler');
    assert.ok(/requireAuth/.test(handler[0]),
      'createVersion 写库却不鉴权，与同文件 activateVersion/setProcessDomainBlock 的门槛不一致');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-PROMPT-WIRING：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });

/* 覆盖边界（如实登记，不假装闭合）：
 * - ⑤d 是静态锚。真实 IPC 鉴权反例需要起 ipcMain 会话，本门未做；输入校验部分
 *   （⑤a/⑤b/⑤c）走的是服务层真实调用，因此校验逻辑必须落在 service 而非只在
 *   handler 里，否则这三条会在"handler 里校验、service 裸奔"时假绿。
 * - ④ 只证明云端不注入。语料本身取自 desensitized_prompt，本门不重复验证脱敏管线。
 */
