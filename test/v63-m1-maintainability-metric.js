'use strict';

/**
 * V6.3 O-7 反例门：M1 增量门对「追加式登记表」的度量口径必须能红。
 *
 * 背景：`src/main/db-migrations.ts` 是追加式迁移登记表，按总行数冻结等于冻结此后所有迁移
 * （O-4 落地 v83 时就撞上了）。改为按「行数 ÷ 登记项数」摊薄度量后，必须证明三件事，
 * 否则这个新口径可能只是一个永远通过的摆设：
 *   1. 结构性增长（又追加一个正常大小的迁移包）不判红——这是改口径的目的；
 *   2. 单包臃肿 / 非迁移内容膨胀仍判红——这是口径必须保留的判别力；
 *   3. entryPattern 匹配不到任何登记项时**响亮失败**，而不是静默放行——
 *      否则"把文件登记成追加式登记表"就成了绕过整条 fileLines 判定的口子。
 *
 * 做法：用合成的登记表文件 + 合成基线驱动真实门脚本，只断言 failures 里与追加式登记表
 * 相关的那条，不受真实仓库其余维度影响。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const GATE = path.join(ROOT, 'scripts', 'maintainability-incremental-gate.js');
const REAL_BASELINE = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'scripts', 'm1-maintainability-baseline.json'), 'utf8'),
);

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm1-metric-'));
const results = [];

function t(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}`); } catch (error) {
    results.push({ name, ok: false, message: error.message });
    console.error(`  ✗ ${name}\n     ↳ ${error.message}`);
  }
}

/** 造一个 `entries` 条、每条 `linesPerEntry` 行的合成登记表。 */
function writeRegistry(fileName, entries, linesPerEntry) {
  const out = ['const VERSIONED_MIGRATIONS = ['];
  for (let i = 1; i <= entries; i += 1) {
    out.push('  {');
    out.push(`    version: ${i},`);
    // 减去 `{`、`version:`、`},` 三行，其余用占位语句凑够每条目标行数。
    for (let k = 0; k < Math.max(0, linesPerEntry - 3); k += 1) out.push(`    // stmt ${i}-${k}`);
    out.push('  },');
  }
  out.push('];');
  // 两行包裹（数组开合）不属于任何登记项，扣掉后总行数才恰好等于 entries × linesPerEntry，
  // 否则比值天然比目标高一点点，测的就不是口径而是夹具的凑整误差。
  out.splice(3, 2);
  const abs = path.join(workDir, fileName);
  fs.writeFileSync(abs, out.join('\n'), 'utf8');
  return abs;
}

/** 用合成基线跑一次真实门，返回它对该登记表报出的失败项（可能为空）。 */
function runGate(fileName, maxLinesPerEntry, entryPattern) {
  const baselinePath = path.join(workDir, `baseline-${fileName}.json`);
  fs.writeFileSync(baselinePath, JSON.stringify({
    ...REAL_BASELINE,
    appendOnlyRegistries: {
      [fileName]: {
        metric: 'linesPerEntry',
        // 合成夹具用自己的正则，不去读真实基线——否则真实基线换了守护对象，
        // 这些与"度量口径"无关的用例会跟着一起崩，掩盖真正的回归。
        entryPattern: entryPattern ?? '^\\s+version:\\s*\\d+,\\s*$',
        maxLinesPerEntry,
      },
    },
  }), 'utf8');
  const proc = spawnSync(process.execPath, [GATE], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, M1_GATE_BASELINE: baselinePath, M1_GATE_REGISTRY_ROOT: workDir },
  });
  const text = `${proc.stdout}${proc.stderr}`;
  const start = text.indexOf('{');
  assert.ok(start >= 0, `门未输出证据 JSON：${text.slice(0, 400)}`);
  const evidence = JSON.parse(text.slice(start));
  return (evidence.failures || []).filter(f => f.startsWith('appendOnlyRegistries:'));
}

console.log('── V6.3 O-7 追加式登记表度量口径 ──────────────────────────');

t('TC63-O7-001 基准登记表（80 条 × 100 行）在 100 行/条基线下不判红', () => {
  writeRegistry('registry-base.ts', 80, 100);
  assert.deepStrictEqual(runGate('registry-base.ts', 100), []);
});

t('TC63-O7-002 结构性增长：再追加 20 个同样大小的迁移包，仍不判红（这是改口径的目的）', () => {
  writeRegistry('registry-grown.ts', 100, 100);
  const failures = runGate('registry-grown.ts', 100);
  assert.deepStrictEqual(
    failures, [],
    '按总行数冻结时这里必红（8000→10000 行）；按摊薄比值度量必须放行，否则等于冻结所有后续迁移',
  );
});

t('TC63-O7-003 单包臃肿：条目数不变、单条行数翻倍 → 必须判红', () => {
  writeRegistry('registry-bloated.ts', 80, 200);
  const failures = runGate('registry-bloated.ts', 100);
  assert.strictEqual(failures.length, 1, `臃肿必须被拦下，实际 failures=${JSON.stringify(failures)}`);
  assert.match(failures[0], /每登记项 [\d.]+ 行 > 基线 100/);
});

t('TC63-O7-004 非迁移内容膨胀：条目数不变、文件尾部塞入大量与迁移无关的行 → 必须判红', () => {
  const abs = writeRegistry('registry-padded.ts', 80, 100);
  fs.appendFileSync(abs, `\n${'// unrelated helper\n'.repeat(2000)}`, 'utf8');
  const failures = runGate('registry-padded.ts', 100);
  assert.strictEqual(failures.length, 1, '塞非迁移内容只抬分子，比值必须上升并判红');
});

t('TC63-O7-005 entryPattern 匹配不到登记项时响亮失败，不得静默放行', () => {
  writeRegistry('registry-nomatch.ts', 80, 100);
  const failures = runGate('registry-nomatch.ts', 100, '^\\s+revision:\\s*\\d+,\\s*$');
  assert.strictEqual(failures.length, 1, '正则写错必须报错——否则登记进来再写错正则就绕过了整条 fileLines 判定');
  assert.match(failures[0], /未匹配到任何登记项/);
});

t('TC63-O7-006 声明的登记表文件不存在时判红，不得当作"没这回事"跳过', () => {
  const failures = runGate('registry-absent.ts', 100);
  assert.strictEqual(failures.length, 1);
  assert.match(failures[0], /声明的登记表不存在/);
});

t('TC63-O7-007 真实基线：追加式登记表不得同时出现在 critical.fileLines（两处都判＝新增迁移必红）', () => {
  const declared = Object.keys(REAL_BASELINE.appendOnlyRegistries || {});
  assert.ok(declared.length > 0, '必须至少声明一个追加式登记表，否则这条口径无人使用');
  for (const file of declared) {
    assert.ok(
      !Object.prototype.hasOwnProperty.call(REAL_BASELINE.critical.fileLines, file),
      `${file} 同时被两处判定，新增迁移仍会必红`,
    );
  }
});

t('TC63-O7-008 真实登记表：声明的 entryPattern 能在真实源码上数出登记项（正则与实现不得脱节）', () => {
  for (const [file, spec] of Object.entries(REAL_BASELINE.appendOnlyRegistries || {})) {
    const abs = path.join(ROOT, file);
    assert.ok(fs.existsSync(abs), `${file} 不存在`);
    const hits = fs.readFileSync(abs, 'utf8').split(/\r?\n/).filter(l => new RegExp(spec.entryPattern).test(l));
    assert.ok(hits.length > 0, `${file} 的 entryPattern 在真实源码上匹配为 0——门会红，但根因是正则而不是代码`);
    assert.ok(
      hits.length / (spec.capturedEntries || hits.length) > 0.5,
      `${file} 实际匹配 ${hits.length} 项，与基线记录的 ${spec.capturedEntries} 项相差过大，正则很可能只匹配到了一部分`,
    );
  }
});

fs.rmSync(workDir, { recursive: true, force: true });

const failed = results.filter(r => !r.ok);
console.log(`\nV6.3 O-7 度量口径反例：通过 ${results.length - failed.length} / ${results.length}`);
if (failed.length) process.exit(1);
