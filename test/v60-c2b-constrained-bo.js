'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/ml.ts'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src/main/preload.ts'), 'utf8');
const page = fs.readFileSync(path.join(root, 'src/renderer/pages/page-ml-monitor.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'ml/server.py'), 'utf8');
const engine = fs.readFileSync(path.join(root, 'ml/engines/gpbo.py'), 'utf8');

assert(ipc.includes("ipcErr('PROCESS_CODE_REQUIRED'"), '主动采样必须阻断缺失 processCode');
assert(ipc.includes('(process_code = ? OR process_code IS NULL)'), '字段边界必须按工艺过滤');
assert(ipc.includes('t.process_code = ? AND v.actual_value IS NOT NULL'), '步限基准必须来自同工艺权威实测值');
// V6.8 S2-3（R18）：研究页签连同「主动采样」入口已移除，preload 出口按 R-C 撤下；主进程 handler 与 ML 引擎保留给
// S3 数据引擎调用。原两条「preload 暴露新契约 / 页面传当前工艺」升级为守「已撤出」，上面的服务端工艺边界断言照旧。
assert(!/suggestSampling\s*:/.test(preload), 'R18：研究页签已移除，preload 不得再暴露 ml.suggestSampling');
assert(!/\.suggestSampling\(/.test(page), 'R18：模型治理页不得再调用主动采样');
// V6.8 H12：带 training_run_id 时改用该版本的引擎，缺省仍是按 process_code 选出的局部引擎 _te。
assert(server.includes("_suggest_sampling_handler(_ve['engine'] if _ve is not None else _te, payload)"), 'ML 路由必须使用按 process_code 选出的局部引擎（带版本时用版本引擎）');
assert(engine.includes("'optimizer_generated': True"), '优化器建议必须携带显式来源标记，供 N2 安全门识别');

const python = path.join(root, 'ml', '.venv', 'Scripts', 'python.exe');
const result = childProcess.spawnSync(python, ['-m', 'unittest', 'ml.tests.test_c2b_constrained_bo'], {
  cwd: root,
  encoding: 'utf8',
});
if (result.status !== 0) {
  process.stderr.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  process.exit(result.status || 1);
}
process.stdout.write(result.stdout || result.stderr || '');
console.log('V6.0 C2b constrained BO contract passed');
