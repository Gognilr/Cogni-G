'use strict';
/**
 * TC64-EXPR-SEED —— V6.4 D2：表达式约束种子与行业包 `expression_rules` 段
 *
 * 根因（docs/V6.4/解决方案.md §5①）：`expression_rules` 表自 v019 建表以来从未有
 * 任何 INSERT 种子；19 个随包行业包 payload 也没有这一段——用户新建第一条表达式
 * 约束前，界面和文档一样是空的，看不出这个功能长什么样。
 *
 * 本门守：
 *   ①「先红」结构性证据——v019 的 statements 数组里没有任何一条 INSERT expression_rules
 *     （证明改动前任何一个只跑到 v019 的库，本表必然是空的，不是巧合）；
 *   ②「后绿」——全量 initDatabase 之后，`expression_rules` 至少有 4 条针状焦演示种子，
 *     全部 `enabled=0`、`process_code='needle_coke'`；
 *   ③ 每条种子的 expr_json 都能被 `validateExprAst` 判定合法，且能被
 *     `constraintCompilerService.compile()` 真正编译出 `EXPRESSION_RULE` 约束（status 不为
 *     BLOCKED）——不是只断言行数；
 *   ④ 覆盖三种形态：跨字段比较 / 带算术偏置 / 多条件 AND-OR；
 *   ⑤ 行业包结构：`BUILTIN_NEEDLE_COKE_PACK.payload.expression_rules` 携带同名种子；
 *   ⑥ 一键装配任一行业包（以 alkylation.cgpack 为例）后，该工艺也有 `expression_rules` 示例；
 *   ⑦ 篡改 `.cgpack` 的 `expression_rules` 段必须被 `parsePackFile` 拒绝（sha256 覆盖全 payload，
 *     不是只覆盖旧字段）。
 *
 * 运行：electron --no-sandbox test/v64-d2-expression-seed.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const database = require(path.join(root, 'dist', 'main', 'database'));
const { validateExprAst } = require(path.join(root, 'dist', 'services', 'expression-ast'));
const { constraintCompilerService } = require(path.join(root, 'dist', 'services', 'constraint-compiler-service'));
const packSvc = require(path.join(root, 'dist', 'services', 'industry-pack-service'));

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

function finish(code) {
  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-EXPR-SEED：${passed.length}/${passed.length + failed.length}`);
  try { process.exitCode = code; } catch (_) {}
  try { app.exit(code); } catch (_) {}
  setTimeout(() => { try { process.exit(code); } catch (_) {} }, 300);
}

async function main() {
  // ── ①「先红」结构性证据：v019 建表 DDL 没有任何 INSERT 种子 ──────────────
  check('红点①：v019.ts 的 statements 不含任何 expression_rules 的 INSERT（本表历来无种子）', () => {
    const v019Source = fs.readFileSync(path.join(root, 'src', 'main', 'migrations', 'v019.ts'), 'utf8');
    assert.ok(/CREATE TABLE IF NOT EXISTS expression_rules/.test(v019Source), '应能定位到建表语句');
    assert.ok(!/INSERT INTO expression_rules/i.test(v019Source), 'v019 不得含 INSERT——种子改动只应落在 db-seeds-demo.ts / industry-pack-service.ts');
  });

  database.initDatabase(':memory:');
  const db = database.getDatabase();

  // ── ②「后绿」：全量种子链路跑完后表非空 ────────────────────────────────
  let demoRows = [];
  check('绿：expression_rules 至少 4 条针状焦演示种子', () => {
    demoRows = db.prepare(`SELECT * FROM expression_rules WHERE process_code = 'needle_coke' ORDER BY id`).all();
    assert.ok(demoRows.length >= 4, `实际 ${demoRows.length} 条`);
  });
  check('演示种子全部 enabled=0（示例不参与真实拦截）', () => {
    assert.ok(demoRows.every(r => r.enabled === 0), `实际 enabled 值：${demoRows.map(r => r.enabled).join(',')}`);
  });
  check('演示种子名称均以"演示·"打头（与用户自建规则可分辨）', () => {
    assert.ok(demoRows.every(r => /^演示·/.test(r.name)), demoRows.map(r => r.name).join(' | '));
  });
  check('source 列存在则必须打 demo_seed 标记（列尚未随迁移落地时本项跳过，见任务报告的迁移申请）', () => {
    const cols = db.prepare("PRAGMA table_info(expression_rules)").all().map(c => c.name);
    if (!cols.includes('source')) return; // 列未就位，非本次改动范围内可修复项
    assert.ok(demoRows.every(r => r.source === 'demo_seed'), demoRows.map(r => r.source).join(','));
  });

  // ── ③ 每条种子必须真的能被表达式规则编译器编译 ──────────────────────────
  check('每条种子 expr_json 通过 validateExprAst 结构校验', () => {
    for (const r of demoRows) {
      const ast = JSON.parse(r.expr_json);
      const result = validateExprAst(ast);
      assert.ok(result.ok, `${r.name}：${result.error}`);
    }
  });
  check('每条种子能被 constraintCompilerService 真正编译为 EXPRESSION_RULE（非 BLOCKED）', () => {
    const inputRows = demoRows.map(r => ({ ...r, enabled: 1 })); // 编译能力与 enabled 开关无关，强制打开以验证可编译性
    const set = constraintCompilerService.compile({ process_code: 'needle_coke', expression_rules: inputRows });
    const compiled = set.constraints.filter(c => c.kind === 'EXPRESSION_RULE');
    assert.strictEqual(compiled.length, demoRows.length, `期望编译出 ${demoRows.length} 条，实得 ${compiled.length}`);
    assert.ok(compiled.every(c => c.status !== 'BLOCKED'), JSON.stringify(compiled.map(c => c.status)));
  });

  // ── ④ 覆盖三种形态 ───────────────────────────────────────────────────
  check('覆盖跨字段比较形态（两个 field 节点直接比较）', () => {
    const hasCrossField = demoRows.some(r => {
      const ast = JSON.parse(r.expr_json);
      return ast.t === 'bin' && ['>', '>=', '<', '<=', '==', '!='].includes(ast.op)
        && ast.l && ast.l.t === 'field' && ast.r && ast.r.t === 'field';
    });
    assert.ok(hasCrossField, '未发现纯跨字段比较形态的种子');
  });
  check('覆盖带算术偏置形态（比较的一侧含 + / - / * //）', () => {
    const hasOffset = demoRows.some(r => {
      const ast = JSON.parse(r.expr_json);
      const side = (n) => n && n.t === 'bin' && ['+', '-', '*', '/'].includes(n.op);
      return ast.t === 'bin' && (side(ast.l) || side(ast.r));
    });
    assert.ok(hasOffset, '未发现带算术偏置形态的种子');
  });
  check('覆盖多条件 AND/OR 形态', () => {
    const hasLogic = demoRows.some(r => {
      const ast = JSON.parse(r.expr_json);
      return ast.t === 'bin' && (ast.op === 'and' || ast.op === 'or');
    });
    assert.ok(hasLogic, '未发现多条件 AND/OR 形态的种子');
  });

  // ── ⑤ 行业包结构：BUILTIN_NEEDLE_COKE_PACK 自带同名段 ─────────────────
  check('BUILTIN_NEEDLE_COKE_PACK.payload.expression_rules 携带 >=4 条同名种子', () => {
    const bp = packSvc.BUILTIN_NEEDLE_COKE_PACK.payload.expression_rules || [];
    assert.ok(bp.length >= 4, `实际 ${bp.length} 条`);
    const dbNames = new Set(demoRows.map(r => r.name));
    for (const r of bp) assert.ok(dbNames.has(r.name), `包内种子 ${r.name} 未出现在库里（两处定义已不同步）`);
  });

  // ── ⑥ 一键装配任一行业包后该工艺也有示例 ───────────────────────────────
  check('导入 alkylation.cgpack 后 alkylation 工艺也有 expression_rules 示例', () => {
    const text = fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'alkylation.cgpack'), 'utf8');
    const file = packSvc.parsePackFile(text);
    assert.ok((file.payload.expression_rules || []).length >= 1, '包 payload 里没有 expression_rules');
    const fresh = database.initDatabase(path.join(root, 'test', '.tmp-d2-alk.db'));
    try {
      const res = packSvc.importPack(fresh, file, { strategy: 'skip', onlyIfEmpty: false, packId: file.manifest.pack_id });
      assert.ok(res.ok, res.error || 'import failed');
      const rows = fresh.prepare(`SELECT * FROM expression_rules WHERE process_code = 'alkylation'`).all();
      assert.ok(rows.length >= 1, `实际 ${rows.length} 条`);
      const ast = JSON.parse(rows[0].expr_json);
      assert.ok(validateExprAst(ast).ok, '装配后的表达式约束必须结构合法');
    } finally {
      try { fresh.close(); } catch (_) {}
      try { fs.unlinkSync(path.join(root, 'test', '.tmp-d2-alk.db')); } catch (_) {}
    }
  });

  // ── ⑦ 篡改 expression_rules 段必须被 parsePackFile 拒绝 ─────────────────
  check('篡改 .cgpack 的 expression_rules 段 → parsePackFile 必须抛错', () => {
    const text = fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8');
    const obj = JSON.parse(text);
    assert.ok((obj.payload.expression_rules || []).length >= 1, '样本包本身必须携带 expression_rules 才能验证篡改检测');
    obj.payload.expression_rules[0].expr_json.op = obj.payload.expression_rules[0].expr_json.op === '>' ? '<' : '>';
    let threw = false;
    try { packSvc.parsePackFile(JSON.stringify(obj)); } catch (_) { threw = true; }
    assert.ok(threw, '篡改 expression_rules 段后 parsePackFile 应因 sha256 不匹配而拒绝');
  });
  check('未篡改的 .cgpack（含 expression_rules 段）parsePackFile 正常放行', () => {
    const text = fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8');
    const file = packSvc.parsePackFile(text);
    assert.ok((file.payload.expression_rules || []).length >= 1);
  });

  finish(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); finish(1); });
