/* D1p 专项：无依赖 M4 与列存工件契约。运行前需 npm run build。 */
const assert = require('assert');
const path = require('path');

const m4 = require(path.join(__dirname, '..', 'dist/services/timeseries-m4-downsampling'));
const columnar = require(path.join(__dirname, '..', 'dist/services/columnar-timeseries-contract'));

function test(name, fn) {
  try { fn(); console.log('PASS', name); }
  catch (error) { console.error('FAIL', name, error); process.exitCode = 1; }
}

test('D1p-1 M4 每像素桶保留 first/min/max/last，且输出时序有序', () => {
  const points = [];
  for (let i = 0; i < 20; i++) points.push({ timestamp: i, value: i === 6 ? -100 : i === 8 ? 200 : i });
  const sampled = m4.downsampleM4(points, 2);
  assert(sampled.length <= 8, '两像素桶最多保留 8 点');
  assert(sampled.some(p => p.value === -100), '尖谷不可丢失');
  assert(sampled.some(p => p.value === 200), '尖峰不可丢失');
  assert.deepStrictEqual(sampled.map(p => p.timestamp), [...sampled].map(p => p.timestamp).sort((a, b) => a - b), '输出应按时间原序');
});

test('D1p-2 小数据保持原样，乱序/非法值阻断', () => {
  const small = [{ timestamp: 1, value: 1 }, { timestamp: 2, value: 2 }];
  assert.deepStrictEqual(m4.downsampleM4(small, 2), small);
  assert.throws(() => m4.downsampleM4([{ timestamp: 2, value: 1 }, { timestamp: 1, value: 2 }], 1), /非递减/);
  assert.throws(() => m4.downsampleM4([{ timestamp: 'bad', value: 1 }], 1), /不可解析/);
});

test('D1p-3 工件仅可由 batch + SHA 生成，默认列存运行时不可用即诚实报告', () => {
  const ref = columnar.buildColumnarArtifactRef('C:\\temp\\cogni', 42, 'a'.repeat(64));
  assert.strictEqual(ref.fileName, `import-42-${'a'.repeat(64)}.parquet`);
  assert(ref.absolutePath.includes('timeseries-parquet'), '工件必须落 userData 专属目录');
  assert.throws(() => columnar.buildColumnarArtifactRef('C:\\temp\\cogni', 42, '../x'), /SHA-256/);
  assert.throws(() => columnar.buildColumnarArtifactRef('C:\\temp\\cogni', 1.9, 'a'.repeat(64)), /正整数/, '小数批次 ID 不得静默截断');
  const runtime = columnar.inspectColumnarRuntime();
  assert.strictEqual(runtime.available, false, '当前锁文件未提供驱动时不可伪报可用');
  assert.deepStrictEqual(columnar.DUCKDB_READONLY_POLICY, { readOnly: true, allowCreate: false, allowInstallExtensions: false, allowExternalAccess: false });
});

test('D1p-4 运行时必须真实加载依赖，Electron ABI 加载失败不得假绿', () => {
  const missing = new Error('missing');
  missing.code = 'MODULE_NOT_FOUND';
  assert.deepStrictEqual(
    columnar.inspectColumnarRuntime(() => { throw missing; }),
    { available: false, reason: 'DEPENDENCY_NOT_INSTALLED' },
  );
  assert.deepStrictEqual(
    columnar.inspectColumnarRuntime((moduleId) => {
      if (moduleId === 'duckdb') throw new Error('NODE_MODULE_VERSION mismatch');
      return {};
    }),
    { available: false, reason: 'DEPENDENCY_LOAD_FAILED' },
  );
  assert.deepStrictEqual(
    columnar.inspectColumnarRuntime((moduleId) => {
      if (moduleId === 'parquetjs-lite') throw missing;
      return {};
    }),
    { available: true, driver: 'duckdb', parquetWriter: 'apache-arrow' },
  );
});

if (process.exitCode) process.exit(process.exitCode);
