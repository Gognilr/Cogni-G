const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function main() {
  const adapters = require('../dist/services/file-adapters');
  const { generate, validateScenario } = require('../dist/tools/data-factory/generate');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-review-b3-'));
  try {
    const baseScenario = JSON.parse(fs.readFileSync(path.resolve('src/tools/data-factory/scenarios/minimal-3node.json'), 'utf8'));
    for (const bad of ['.', '..', '../escape', 'a/b', 'C:\\escape', '\\\\server\\share']) {
      assert.throws(() => validateScenario({ ...baseScenario, dataset_id: bad }), /dataset_id/);
    }
    const generated = generate({
      scenarioPath: path.resolve('src/tools/data-factory/scenarios/minimal-3node.json'),
      outDir: path.join(root, 'datasets'),
    });
    assert.strictEqual(path.dirname(generated.outPath), path.join(root, 'datasets'));
    assert(fs.existsSync(path.join(generated.outPath, 'manifest.json')));
    assert(!fs.readdirSync(path.join(root, 'datasets')).some(name => name.includes('.tmp-') || name.includes('.bak-')));

    const small = path.join(root, 'small.txt');
    fs.writeFileSync(small, '12345');
    assert.throws(() => adapters.readFileWithSha(small, 4), e => e && e.errorCode === 'FILE_TOO_LARGE');
    const csv = path.join(root, 'multiline.csv');
    fs.writeFileSync(csv, 'time,tag,value,note\r\n"2026-02-28 10:00:00",T-1,12.5,"line1\r\nline2"\r\n');
    const parsedCsv = await adapters.csvFileAdapter.parseLocalFile(csv);
    assert.strictEqual(parsedCsv.rows.length, 2);
    assert.strictEqual(parsedCsv.rows[1][3], 'line1\r\nline2');
    const badCsv = path.join(root, 'unclosed.csv');
    fs.writeFileSync(badCsv, 'a,b\r\n1,"broken\r\n');
    await assert.rejects(() => adapters.csvFileAdapter.parseLocalFile(badCsv), e => e && e.errorCode === 'CSV_UNCLOSED_QUOTE');

    const emptyQuality = adapters.computeImportedQuality({
      samples: [], unmapped: [], unmappedTagCounts: [], badRows: 0, badRowExamples: [], dataRowCount: 1,
    });
    assert.strictEqual(emptyQuality.assessable, false);
    assert.strictEqual(emptyQuality.qualityScore, null);
    assert.strictEqual(adapters.parseStrictFiniteNumber('12abc'), null);
    assert.strictEqual(adapters.parseStrictFiniteNumber('1.2 kg'), null);
    assert.strictEqual(adapters.parseStrictFiniteNumber('3,500'), null);
    assert.strictEqual(adapters.parseStrictFiniteNumber('-1.25e3'), -1250);
    assert.strictEqual(adapters.normalizeTimestamp('2026-02-30 10:00:00'), null);
    assert.strictEqual(adapters.normalizeTimestamp('01/02/2026'), null);
    assert.strictEqual(adapters.normalizeTimestamp('2026-02-28 10:00:00'), '2026-02-28T10:00:00');
    // V6.4 R5：normalizeTimestamp 已统一为**唯一壁钟口径**（所有出口无 Z / 无 offset）。
    // 期望值必须按运行机器时区**动态**算——原判据写死 '2026-02-28T02:00:00Z'，
    // 既守着已被淘汰的 UTC 形状，又会在任何非 UTC+8 的机器上假失败。
    const withOffset = '2026-02-28T10:00:00+08:00';
    const instant = new Date(withOffset);
    const pad2 = n => String(n).padStart(2, '0');
    const expectedWallClock = `${instant.getFullYear()}-${pad2(instant.getMonth() + 1)}-${pad2(instant.getDate())}`
      + `T${pad2(instant.getHours())}:${pad2(instant.getMinutes())}:${pad2(instant.getSeconds())}`;
    const normalizedWithOffset = adapters.normalizeTimestamp(withOffset);
    assert.strictEqual(normalizedWithOffset, expectedWallClock, '带 offset 的 ISO 必须归一到同一壁钟口径');
    // 口径唯一性本身也要守住：出现第二种形状就是 R5 修复被回退了。
    assert(!/Z$/.test(normalizedWithOffset) && !/[+-]\d{2}:\d{2}$/.test(normalizedWithOffset),
      `归一结果不得保留 Z/offset，实得 ${normalizedWithOffset}`);

    const json = path.join(root, 'dangerous.json');
    fs.writeFileSync(json, '{"rows":[{"__proto__":{"polluted":true}}]}');
    await assert.rejects(() => adapters.jsonFileAdapter.parseLocalFile(json), e => e && e.errorCode === 'JSON_DANGEROUS_KEY');

    // 独立 oracle：只读取落盘产物，不读取 PipelineResult/TruthLedger。
    const readBook = async prefix => {
      const rel = generated.files.find(file => file.rel.startsWith(prefix)).rel;
      return adapters.excelFileAdapter.parseLocalFile(path.join(generated.outPath, rel));
    };
    const lots = await readBook('handover/02_');
    const blends = await readBook('handover/04_');
    const cycles = await readBook('handover/05_');
    const products = await readBook('handover/06_');
    const yields = await readBook('handover/08_');
    assert.strictEqual(lots.dataRowCount, 4);
    assert.strictEqual(cycles.dataRowCount, 4);
    assert.strictEqual(products.dataRowCount, 4);
    const lotIds = new Set(lots.rows.slice(lots.headerRowIndex + 1).map(row => row[0]));
    const blendIds = new Set(blends.rows.slice(blends.headerRowIndex + 1).map(row => row[0]));
    for (const row of blends.rows.slice(blends.headerRowIndex + 1)) assert(lotIds.has(row[2]), `掺混记录引用未知采购批 ${row[2]}`);
    for (const row of cycles.rows.slice(cycles.headerRowIndex + 1)) assert(blendIds.has(row[5]), `周期记录引用未知掺混批 ${row[5]}`);
    const yieldRows = yields.rows.slice(yields.headerRowIndex + 1);
    assert.strictEqual(yieldRows.length, 8);
    assert(Math.abs(Number(yieldRows[0][5]) - 201.522869) < 1e-9, '固定夹具首周期进料量漂移');
    assert(Math.abs(Number(yieldRows[1][5]) - 150.014238) < 1e-9, '固定夹具首周期产品量漂移');
    for (let i = 0; i < yieldRows.length; i += 2) {
      const feed = Number(yieldRows[i][5]);
      const product = Number(yieldRows[i + 1][5]);
      const declared = parseFloat(String(yieldRows[i + 1][8]).replace(/[^0-9.]/g, ''));
      const recomputed = Math.round(product / feed * 10_000) / 100;
      assert.strictEqual(recomputed, declared, `第 ${i / 2 + 1} 周期文件内收率与独立复算不一致`);
    }
    console.log('V6.0 external review batch 3 regression passed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error);
  process.exit(1);
});
