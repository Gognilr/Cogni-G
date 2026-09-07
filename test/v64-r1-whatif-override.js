'use strict';

/*
 * TC64-WHATIF-OVERRIDE
 *
 * 这不是 helper 形状测试：通过真实 registerMlHandlers 注册 IPC，给它一个
 * taskContextBuilder 产出的六层包形状，并让 ML 回执只读取 layer3 嵌套指标。
 * 修复前第一条正向门必须失败（两个不同覆盖值仍得到同一预测）；修复后
 * 同一门转绿，同时覆盖 point / sweep / gain matrix 和未命中字段语义。
 */
const assert = require('assert');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);

function nestedMetricValue(context, fieldCode) {
  const areas = Array.isArray(context.layer3_process_dynamic) ? context.layer3_process_dynamic : [];
  for (const area of areas) {
    for (const stage of (Array.isArray(area.stages) ? area.stages : [])) {
      for (const unit of (Array.isArray(stage.units) ? stage.units : [])) {
        for (const metric of (Array.isArray(unit.metrics) ? unit.metrics : [])) {
          if (metric.field_code === fieldCode) return Number(metric.actual_value ?? metric.current_value);
        }
      }
    }
  }
  return 0;
}

function makeContext(taskId) {
  return {
    task_id: taskId,
    layer1_task_basic: { process_code: 'R1_TEST_PROCESS' },
    layer3_process_dynamic: [{
      area_code: 'AREA-1',
      stages: [{
        stage_code: 'STAGE-1',
        units: [{
          unit_code: 'UNIT-1',
          metrics: [{ field_code: 'r1_input', actual_value: 5, current_value: 5 }],
        }],
      }],
    }],
  };
}

async function main() {
  await app.whenReady();
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => {
    originals.push([object, key, object[key]]);
    object[key] = value;
  };
  const taskId = 640001;
  const observedContexts = [];

  try {
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));

    const database = require(dist('main', 'database'));
    const processRepo = require(dist('repositories', 'process-repository')).processRepository;
    const contextBuilder = require(dist('services', 'task-context-builder')).taskContextBuilder;
    const mlBridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;

    const detail = {
      id: taskId,
      task: { id: taskId, process_code: 'R1_TEST_PROCESS' },
      process_metric_values: [{ field_code: 'r1_input', actual_value: 5, current_value: 5 }],
    };
    replace(processRepo, 'getTaskDetail', () => detail);
    replace(processRepo, 'getMLPrediction', () => ({
      prediction_json: JSON.stringify({ predictions: { r1_target: { value: 10 } } }),
      shap_json: null,
    }));
    replace(contextBuilder, 'build', () => makeContext(taskId));
    replace(mlBridge, 'predictEphemeral', async ({ context_json }) => {
      const snapshot = JSON.parse(JSON.stringify(context_json));
      observedContexts.push(snapshot);
      const input = nestedMetricValue(snapshot, 'r1_input');
      return {
        prediction_json: JSON.stringify({ predictions: { r1_target: { value: input * 2, q10: input, q90: input } } }),
        ood_status: 'in_dist',
      };
    });
    replace(database, 'getDatabase', () => ({
      prepare(sql) {
        return {
          get(fieldCode) {
            if (sql.includes('FROM field_dictionary')) {
              const code = String(fieldCode);
              return {
                field_name: code,
                unit: 'u',
                safe_range_min: 0,
                safe_range_max: 10,
                monotonic_json: null,
              };
            }
            if (sql.includes('FROM analysis_tasks')) return { process_code: 'R1_TEST_PROCESS' };
            return undefined;
          },
          all() { return []; },
          run() { return { changes: 1 }; },
        };
      },
    }));

    // E1/T1-3：覆盖 helper 的唯一实现已迁到 What-if 预测层（核心层），
    // ml.ts 也改从那里 import——反例必须打在同一个模块上，否则本门恒绿。
    const whatIfServiceModule = require(dist('services', 'whatif-predict-service'));
    if (process.env.R1_FLAT_REVERT === '1') {
      // 反例模式：模拟把共享 helper 回退成旧的 flat-only 写法；第一条门必须重新失败。
      whatIfServiceModule.applyNestedOverrides = (context, overrides) => {
        context.process_metric_values = Object.entries(overrides).map(([field_code, value]) => ({
          field_code,
          actual_value: value,
          current_value: value,
        }));
        return [];
      };
    }

    const { EntityAccessError } = require(dist('main', 'entity-access-guard'));
    const { registerMlHandlers } = require(dist('main', 'ipc', 'ml'));
    registerMlHandlers({
      assertEntityAccess(kind, id) {
        if (kind !== 'task' || id !== taskId) throw new EntityAccessError('ENTITY_NOT_FOUND', 'task not found');
      },
      requireAuth() {},
      assertPositiveInt() {},
      getMainWindow() { return null; },
      currentUser() { return { id: 1, role: 'admin' }; },
    });
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `missing IPC handler: ${channel}`);
      return handler({ sender: { id: 1 } }, ...args);
    };

    // ① 第一条反例门：当前错误实现的真实表现应在修复前失败（exit 1）。
    const pointLow = await invoke('ml:whatIfPoint', taskId, { r1_input: 1 });
    const pointHigh = await invoke('ml:whatIfPoint', taskId, { r1_input: 9 });
    const lowPrediction = pointLow.predictions.r1_target.value;
    const highPrediction = pointHigh.predictions.r1_target.value;
    assert.notStrictEqual(
      lowPrediction,
      highPrediction,
      `TC64-WHATIF-OVERRIDE-1 red: distinct overrides produced the same prediction (${lowPrediction})`,
    );
    assert.strictEqual(observedContexts[0].layer3_process_dynamic[0].stages[0].units[0].metrics[0].actual_value, 1);
    assert.strictEqual(observedContexts[1].layer3_process_dynamic[0].stages[0].units[0].metrics[0].actual_value, 9);

    const pointWithMissingField = await invoke('ml:whatIfPoint', taskId, { r1_input: 7, absent_field: 99 });
    assert.deepStrictEqual(pointWithMissingField.unmatched_field_codes, ['absent_field'], 'TC64-WHATIF-OVERRIDE-4: IPC should return unmatched field');
    const unmatchedContext = observedContexts[2];
    assert.strictEqual(unmatchedContext.process_metric_values, undefined, 'unmatched field must not create a flat array');
    assert.strictEqual(nestedMetricValue(unmatchedContext, 'r1_input'), 7, 'matched field must remain nested');

    const sweep = await invoke('ml:whatIfSweep', taskId, 'r1_input');
    assert.strictEqual(sweep.ok, true, 'whatIfSweep should succeed');
    assert.strictEqual(sweep.results.length, 20, 'whatIfSweep should produce 20 points');
    const sweepPredictions = sweep.results.map((point) => point.predictions.r1_target?.pred);
    assert(new Set(sweepPredictions).size >= 2, 'TC64-WHATIF-OVERRIDE-3: sweep must vary at least two predictions');

    const gain = await invoke('ml:computeGainMatrix', taskId);
    assert.strictEqual(gain.ok, true, 'computeGainMatrix should succeed');
    assert.notStrictEqual(gain.gains.r1_input.r1_target, 0, 'TC64-WHATIF-OVERRIDE: gain must observe nested perturbation');

    const helperContext = makeContext(taskId);
    const unmatched = whatIfServiceModule.applyNestedOverrides(helperContext, { r1_input: 7, absent_field: 99 });
    assert.deepStrictEqual(unmatched, ['absent_field'], 'TC64-WHATIF-OVERRIDE-4: unmatched field should be returned');
    assert.strictEqual(helperContext.process_metric_values, undefined, 'unmatched field must not create a flat array');
    assert.strictEqual(nestedMetricValue(helperContext, 'r1_input'), 7, 'nested metric must receive actual_value override');
    assert.strictEqual(helperContext.layer3_process_dynamic[0].stages[0].units[0].metrics[0].current_value, 7);
    console.log('TC64-WHATIF-OVERRIDE passed');
  } finally {
    while (originals.length) {
      const [object, key, value] = originals.pop();
      object[key] = value;
    }
    app.quit();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
