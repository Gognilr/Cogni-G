'use strict';

/* V6.2 O1 TC62-CONSTRAINT：事实源编译、确定性哈希、硬约束反例与主进程入口。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const BetterSqlite3 = require('better-sqlite3');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = label => { passed += 1; console.log(`  PASS ${label}`); };

function field(code, extra = {}) {
  return {
    field_code: code,
    process_code: 'O1-P',
    field_category: 'process',
    data_type: 'number',
    unit: 'u',
    dimension: 'dim',
    safe_range_min: 0,
    safe_range_max: 100,
    constraint_type: 'hard',
    ...extra,
  };
}

function baseInput() {
  return {
    process_code: 'O1-P',
    operation: 'GPBO',
    fields: [
      field('mv_temp', { unit: 'C', dimension: 'temperature', safe_range_min: 100, safe_range_max: 200, variable_role: 'MV', max_step_change: 5, monotonic_json: JSON.stringify({ mv_flow: 1 }) }),
      field('mv_flow', { unit: 'kg/h', dimension: 'mass_rate', safe_range_min: 10, safe_range_max: 20, variable_role: 'MV' }),
      field('pv_quality', { unit: '%', dimension: 'dimensionless', safe_range_min: 0, safe_range_max: 100, variable_role: 'CV' }),
    ],
    industrial_limits: [
      { param_code: 'mv_temp', min_value: 120, max_value: 180, unit: 'C', enabled: 1 },
      { param_code: 'mv_flow', min_value: 12, max_value: 18, unit: 'kg/h', enabled: 1 },
    ],
    graph_nodes: [{ node_id: 'o1-reactor', process_code: 'O1-P', physical_constraints_json: JSON.stringify({ mv_temp: { min: 130, max: 170 } }), equipment_class: 'reactor' }],
    expression_rules: [{ id: 1, name: 'temperature floor', process_code: 'O1-P', expr_json: JSON.stringify({ t: 'bin', op: '>=', l: { t: 'field', code: 'mv_temp' }, r: { t: 'const', v: 125 } }), severity: 'hard', enabled: 1 }],
    mechanism_correlations: [{ id: 2, name: 'flow domain', process_code: 'O1-P', expr_json: JSON.stringify({ t: 'bin', op: '>=', l: { t: 'field', code: 'mv_flow' }, r: { t: 'const', v: 12 } }), severity: 'hard', enabled: 1 }],
    current_values: { mv_temp: 140, mv_flow: 15, pv_quality: 80 },
  };
}

app.whenReady().then(() => {
  try {
    const { ConstraintCompilerService } = require(path.join(ROOT, 'dist/services/constraint-compiler-service'));
    const { CONSTRAINT_SET_CONTRACT } = require(path.join(ROOT, 'dist/shared/contracts/constraint-set'));
    const compiler = new ConstraintCompilerService();
    const preload = fs.readFileSync(path.join(ROOT, 'src/main/preload.ts'), 'utf8');
    const graph = fs.readFileSync(path.join(ROOT, 'src/main/ipc/graph.ts'), 'utf8');
    assert(!preload.includes("'graph:compileConstraints'"), 'R2 backend-only O1 channel must stay out of preload');
    assert(graph.includes("ipcMain.handle('graph:compileConstraints'"), 'graph IPC handler missing');
    ok('TC62-CONSTRAINT-001主进程约束入口存在');

    const input = baseInput();
    const set = compiler.compile(input);
    assert.strictEqual(set.contract, CONSTRAINT_SET_CONTRACT);
    assert.strictEqual(set.status, 'READY', JSON.stringify(set));
    assert.deepStrictEqual(set.adapters.gpbo.bounds.mv_temp, [130, 170]);
    assert.deepStrictEqual(set.adapters.gpbo.bounds.mv_flow, [12, 18]);
    assert(set.constraints.some(item => item.kind === 'EQUIPMENT_WORKSPACE'));
    assert(set.constraints.some(item => item.kind === 'MECHANISM_DOMAIN'));
    ok('TC62-CONSTRAINT-002工业极值/设备工作区/机理域合并为唯一边界');

    const reordered = compiler.compile({ ...input, fields: input.fields.slice().reverse(), industrial_limits: input.industrial_limits.slice().reverse(), graph_nodes: input.graph_nodes.slice().reverse() });
    assert.strictEqual(reordered.content_sha256, set.content_sha256, 'same facts in different order must hash equally');
    ok('TC62-CONSTRAINT-003约束集排序与哈希确定');

    const good = compiler.evaluateCandidate(set, { mv_temp: 143, mv_flow: 15 });
    assert.strictEqual(good.passed, true, JSON.stringify(good));
    const stepBad = compiler.evaluateCandidate(set, { mv_temp: 150, mv_flow: 15 });
    assert.strictEqual(stepBad.passed, false);
    assert(stepBad.reasons.some(reason => reason.startsWith('STEP_LIMIT_EXCEEDED:mv_temp')));
    const nonMv = compiler.evaluateCandidate(set, { mv_temp: 143, mv_flow: 15, pv_quality: 80 });
    assert.strictEqual(nonMv.passed, false);
    assert(nonMv.reasons.includes('NON_MV_FIELD:pv_quality'));
    ok('TC62-CONSTRAINT-004候选 MV 白名单与步长反例 fail-closed');

    const missingBounds = compiler.compile({
      process_code: 'O1-P', operation: 'GPBO',
      fields: [field('mv_unbounded', { variable_role: 'MV', safe_range_min: null, safe_range_max: null })],
    });
    assert.strictEqual(missingBounds.status, 'BLOCKED');
    assert(missingBounds.failure_codes.includes('BOUNDS_MISSING:mv_unbounded'));
    const conflict = compiler.compile({
      process_code: 'O1-P', operation: 'GPBO',
      fields: [field('mv_conflict', { variable_role: 'MV', safe_range_min: 0, safe_range_max: 10 })],
      industrial_limits: [{ param_code: 'mv_conflict', min_value: 20, max_value: 30, unit: 'u', enabled: 1 }],
    });
    assert(conflict.failure_codes.includes('CONSTRAINT_CONFLICT:mv_conflict'));
    const badRule = compiler.compile({
      process_code: 'O1-P', operation: 'GPBO', fields: [field('mv_bad', { variable_role: 'MV' })],
      expression_rules: [{ id: 9, name: 'bad', process_code: 'O1-P', expr_json: '{"t":"fn","name":"evil","args":[]}', severity: 'hard', enabled: 1 }],
    });
    assert(badRule.failure_codes.some(code => code.startsWith('EXPRESSION_AST_INVALID:')));
    ok('TC62-CONSTRAINT-005缺硬安全限/范围冲突/非法表达式均阻断');

    const db = new BetterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE field_dictionary (
        field_code TEXT PRIMARY KEY, field_name TEXT NOT NULL, process_code TEXT,
        field_category TEXT, data_type TEXT, unit TEXT, standard_field_type TEXT,
        safe_range_min REAL, safe_range_max REAL, constraint_type TEXT,
        variable_role TEXT, decision_role TEXT, is_manipulable INTEGER,
        max_step_change REAL, monotonic_json TEXT
      );
      CREATE TABLE industrial_limits (param_code TEXT PRIMARY KEY, param_name TEXT, min_value REAL, max_value REAL, unit TEXT, enabled INTEGER);
      CREATE TABLE field_type_dimensions (standard_field_type TEXT, m_exp REAL, l_exp REAL, t_exp REAL, theta_exp REAL, dimensionless INTEGER, pack_id TEXT);
    `);
    db.prepare('INSERT INTO field_type_dimensions VALUES (?,?,?,?,?,?,?)').run('flow', 1, -1, -1, 0, 0, 'builtin');
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,process_code,field_category,data_type,unit,standard_field_type,safe_range_min,safe_range_max,constraint_type,variable_role,is_manipulable)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('db_mv', 'DB MV', 'O1-DB', 'process', 'number', 'kg/h', 'flow', 1, 9, 'hard', 'MV', 1);
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,process_code,field_category,data_type,unit,standard_field_type,safe_range_min,safe_range_max,constraint_type)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('foreign_mv', 'Foreign', 'OTHER', 'process', 'number', 'kg/h', 'flow', 1, 9, 'hard');
    db.prepare('INSERT INTO industrial_limits VALUES (?,?,?,?,?,?)').run('db_mv', 'DB limit', 2, 8, 'kg/h', 1);
    const dbSet = compiler.compileForProcess('O1-DB', { operation: 'GPBO' }, db);
    assert.strictEqual(dbSet.status, 'READY', JSON.stringify(dbSet));
    assert.deepStrictEqual(dbSet.adapters.gpbo.bounds.db_mv, [2, 8]);
    assert(!dbSet.constraints.some(item => item.scope.field_codes.includes('foreign_mv')));
    ok('TC62-CONSTRAINT-006DB事实源按 process_code 隔离并编译');
    db.close();
    console.log(`V6.2 O1 Constraint Compiler passed: ${passed}/6`);
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
    return;
  }
  app.quit();
}).catch(error => { console.error(error && error.stack ? error.stack : error); app.exit(1); });
