/* eslint-disable no-console */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function log(message) { console.log(`[v62-v2-chem] ${message}`); }

app.whenReady().then(() => {
  const fixturePath = path.join(__dirname, 'fixtures', 'v62-chem-counterexamples.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-v2-chem] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  check('001 反例工厂契约覆盖十类时空/物理风险', () => {
    assert.strictEqual(fixture.contract, 'chemical_counterexample_factory.v1');
    assert.strictEqual(fixture.origin, 'SYNTHETIC_COUNTEREXAMPLE');
    assert.strictEqual(fixture.scenarios.length, 10);
    const categories = new Set(fixture.scenarios.map((scenario) => scenario.category));
    for (const category of ['cross_dimension', 'unit_conversion', 'gas_standard_state', 'recycle', 'inventory', 'reaction', 'cycle_phase', 'missing_measurement', 'event_switch', 'lab_lag']) {
      assert(categories.has(category), `missing ${category}`);
    }
  });

  check('002 每个反例都有明确的安全期望而非只生成脏数据', () => {
    for (const scenario of fixture.scenarios) {
      assert(scenario.id && scenario.input.length > 0 && scenario.expected);
      assert(!/PASS|OK|IGNORE/.test(scenario.expected), `${scenario.id} must not default pass`);
    }
  });

  check('003 量纲/标准状态/可观测性反例默认阻断', () => {
    const blocked = fixture.scenarios.filter((scenario) => /BLOCKED|REFERENCE_STATE|UNOBSERVABLE/.test(scenario.expected));
    assert.strictEqual(blocked.length, 3);
  });

  check('004 回流、库存、反应和周期语义不被当作简单外部相等式', () => {
    const expected = new Map(fixture.scenarios.map((scenario) => [scenario.category, scenario.expected]));
    assert.strictEqual(expected.get('recycle'), 'RECYCLE_NOT_EXTERNAL_OUTPUT');
    assert.strictEqual(expected.get('inventory'), 'BALANCED_WITH_INVENTORY');
    assert.strictEqual(expected.get('reaction'), 'STOICHIOMETRIC_TERM_REQUIRED');
    assert.strictEqual(expected.get('cycle_phase'), 'MODE_SPECIFIC');
  });

  check('005 事件切换和化验时滞必须进入证据窗/标签配对', () => {
    assert.strictEqual(fixture.scenarios.find((scenario) => scenario.category === 'event_switch').expected, 'WINDOW_CONTAMINATED');
    assert.strictEqual(fixture.scenarios.find((scenario) => scenario.category === 'lab_lag').expected, 'LABEL_ALIGNMENT_REQUIRED');
  });

  log(`总计 ${passed}/5`);
  if (passed !== 5) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-v2-chem] fatal', error);
  app.exit(1);
  app.quit();
});
