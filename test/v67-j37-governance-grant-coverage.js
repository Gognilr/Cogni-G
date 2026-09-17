'use strict';
/**
 * V6.7 J37 · 业务职责授权入口必须覆盖全部受治理资源类型与动作。
 *
 * 缺陷背景（装机态实测）：模型注册要 `MODEL_VALIDATION` + `CREATE` 的业务授权，
 * 而设置页的授权表单把 `resourceType` **写死成 PRODUCTION_BATCH**，动作只给 3/11、
 * 职责只给 3/8 —— 管理员在产品里**授不出**注册所需的那条权限，于是模型资格/注册
 * 对所有人不可达（装机态原话：「缺少匹配 action、resource 与生产作用域的业务授权」）。
 * IPC 与服务层一直支持全部枚举，缺的只是界面把它们给出来。
 *
 * 判据守**能力**：界面提供的选项必须与服务层枚举一一对齐——枚举从服务层现读，
 * 门自己不抄一份（抄了迟早分家，那时门还是绿的，能力却又缺了）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-settings.js'), 'utf8');
const gov = fs.readFileSync(path.join(root, 'src', 'services', 'governance-service.ts'), 'utf8');

/**
 * 从服务层取枚举。刻意不用正则：这个门的源码要经过多层脚本搬运，
 * 反斜杠在传递中被吃掉过一次（写进去的 \s 变成 s，正则当场语法错）。
 * 纯字符串切片没有转义层，搬到哪都一样。
 */
function enumOf(name) {
  const at = gov.indexOf(name + ' = [');
  assert.ok(at >= 0, `没能从 governance-service 读出 ${name}，判据无从对齐`);
  const from = gov.indexOf('[', at);
  const to = gov.indexOf(']', from);
  assert.ok(from > 0 && to > from, `${name} 的数组边界解析失败`);
  return gov.slice(from + 1, to)
    .split(',')
    .map(x => x.trim().replace(/^'|'$/g, ''))
    .filter(x => /^[A-Z_]+$/.test(x));
}

const types = enumOf('GOVERNED_RESOURCE_TYPES');
const actions = enumOf('GOVERNANCE_ACTIONS');
const duties = enumOf('GOVERNANCE_DUTIES');
assert.ok(types.length >= 10 && actions.length >= 10 && duties.length >= 8,
  `枚举读取异常（types=${types.length} actions=${actions.length} duties=${duties.length}）：`
  + '读不出枚举，下面的覆盖断言就成了恒真');

let passed = 0;
const ok = () => { passed += 1; };

// ── ① 三个枚举必须在界面上全部可选 ──────────────────────────────────────────
for (const [label, list] of [['资源类型', types], ['动作', actions], ['业务职责', duties]]) {
  const missing = list.filter(v => !src.includes("'" + v + "'"));
  assert.deepStrictEqual(missing, [],
    `${label}在授权表单里缺了 ${missing.join(',')}——服务层支持而界面给不出，`
    + '等于这些权限在产品里授不出去（J37：模型注册就是这么对所有人不可达的）');
  ok();
}

// ── ② resourceType 不得写死 ────────────────────────────────────────────────
assert.ok(src.indexOf("resourceType: 'PRODUCTION_BATCH'") < 0,
  "授权提交处不得把 resourceType 写死成 'PRODUCTION_BATCH'：那会让其它 10 种资源永远授不出权限");
assert.ok(src.indexOf('resourceType: resourceType') >= 0,
  '授权提交必须用用户所选的资源类型');
ok();

// ── ③ MODEL_VALIDATION 这条路必须真的通（注册要的就是它）────────────────────
assert.ok(src.indexOf("'MODEL_VALIDATION'") >= 0,
  '模型验证资源类型必须可选——模型注册/晋级/激活的授权全挂在它上面');
assert.ok(src.indexOf("'CREATE'") >= 0,
  '创建动作必须可选——模型注册要的正是 MODEL_VALIDATION + CREATE');
ok();

console.log(`v67-j37-governance-grant-coverage: ${passed}/5 passed`);
