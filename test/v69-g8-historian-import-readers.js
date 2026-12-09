'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const service = read('src/services/historian-import-service.ts');
const ipc = read('src/main/ipc/historian.ts');
const preload = read('src/main/preload.ts');
const gateway = read('src/renderer/pages/page-data-gateway.js');
function block(text, marker, endMarker = '\n  }') {
  const start = text.indexOf(marker);
  if (start < 0) return '';
  const end = text.indexOf(endMarker, start);
  return text.slice(start, end < 0 ? text.length : end + endMarker.length);
}
const scenarios = [
  ['G8_IMPORT_BATCH_AND_STEADY_READS_USE_CANONICAL_RECEIPT_CONTRIBUTIONS', () => {
    const quality = block(service, '  runImportQualityAssessment(');
    const steady = block(service, '  private prepareSteadyDetection(');
    assert.ok(quality.includes('createProcessHistorianReader') && quality.includes('iterateHistorianReceiptPages') && quality.includes('supportsCanonical'), 'quality assessment must use current process and canonical receipt contribution facts');
    assert.ok(steady.includes('createProcessHistorianReader') && steady.includes('iterateHistorianReceiptPages') && steady.includes('supportsCanonical'), 'steady detection must use current process and canonical receipt contribution facts');
    assert.ok(!/(?:FROM|JOIN)\s+historian_samples/i.test(quality + steady), 'quality and steady functions must not query the retired projection');
  }],
  ['G8_ORDINARY_HISTORIAN_READS_NO_LONGER_USE_SAMPLE_PROJECTION', () => {
    for (const method of ['listBatches', 'getBatchDetail', 'findSimilarEpisodes', 'querySamples', 'listSampleFields', 'replayViolations']) {
      const source = method === 'getBatchDetail' ? ipc : service;
      const marker = method === 'getBatchDetail' ? `'historian:getBatchDetail'`
        : method === 'findSimilarEpisodes' ? '  async findSimilarEpisodes(' : `  ${method}(`;
      const match = block(source, marker,
        method === 'getBatchDetail' ? '\n  });' : '\n  }');
      assert.ok(match, `${method} implementation must be present`);
      assert.ok(!/(?:FROM|JOIN)\s+historian_samples/i.test(match), `${method} must not query the retired projection`);
    }
  }],
  ['G8_BROWSER_READERS_REQUIRE_EXPLICIT_SELECTED_PROCESS', () => {
    assert.match(gateway, /historian\.listSampleFields\(_dgProcess\)/);
    assert.match(gateway, /historian\.querySamples\([^\n]*_dgProcess/);
    assert.match(gateway, /opts\.processCode\s*=\s*_dgProcess/);
    assert.match(gateway, /historian\.findSimilarEpisodes\([^\n]*_dgProcess/);
  }],
  ['G8_HISTORIAN_IPC_VALIDATES_SCOPE_AND_PRELOAD_EXPOSES_PROCESS_ARGUMENTS', () => {
    for (const name of ['querySamples', 'listSampleFields', 'replayViolations', 'findSimilarEpisodes']) {
      const nameMarker = `'historian:${name}'`;
      const handler = block(ipc, nameMarker, '\n  });');
      assert.ok(handler.includes('parseIpcInput'), `${name} IPC must parse structured input`);
      assert.ok(handler.includes('assertProcessScope'), `${name} IPC must enforce the selected process scope`);
    }
    assert.ok(/querySamples:\s*\(input:\s*\{[^}]*processCode/.test(preload));
    assert.ok(/listSampleFields:\s*\(processCode/.test(preload));
  }],
  ['Q189_REPLAY_CHART_READS_THE_LOCAL_WALL_TIME_WINDOW', async () => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'Asia/Shanghai';
    try {
      let query;
      const scope = {
        _dgProcess: 'fcc', _dgViolationProcess: 'fcc', _dgViolDetailField: 'TEMP',
        document: { getElementById: () => ({ style: {}, isConnected: true }) },
        window: { api: { historian: { querySamples: async input => { query = input; return { ok: true, data: [] }; } } } },
      };
      const vm = require('node:vm');
      vm.runInNewContext(`${block(gateway, 'function _dgLocalIso(', '\n}')}
        ${block(gateway, 'async function _dgVioDrawDetail(', '\n}')}`, scope);
      await scope._dgVioDrawDetail({ field_code: 'TEMP', segments: [
        { start: '2026-11-28T00:30:00', end: '2026-11-28T01:10:00' },
      ] });
      assert.equal(query.processCode, 'fcc');
      assert.equal(query.fromIso, '2026-11-27T23:30:00');
      assert.equal(query.toIso, '2026-11-28T02:10:00');
    } finally {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  }],
  ['Q101_SELECT_ALL_SUBMITS_ONLY_THE_PREVIEWED_RECORDS', async () => {
    let posted;
    const paired = [{ field_code: 'A_TEMP', label_sampled_at: '2026-11-28T00:30:00' }];
    const scope = {
      _dgPairResult: { paired }, _dgPairSel: new Set(['A_TEMP|2026-11-28T00:30:00']),
      _dgPairSelCount: () => 1, _dgPairKey: point => point.field_code + '|' + point.label_sampled_at,
      requestCapabilityToken: async () => 'fixture', showToast() {}, t: key => key,
      window: { api: { historian: { commitLabelPairing: async (_token, payload) => {
        posted = payload;
        return { ok: true, data: { committed: 1 } };
      } } }, dgPairPreview: async () => {} },
    };
    require('node:vm').runInNewContext(block(gateway, 'window.dgPairCommit =', '\n};'), scope);
    await scope.window.dgPairCommit();
    assert.equal(JSON.stringify(posted), JSON.stringify([{ field_code: 'A_TEMP', sampled_at: '2026-11-28T00:30:00' }]));
  }],
];

(async () => {
  let failed = 0;
  for (const [name, run] of scenarios) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (error) { failed += 1; console.error(`FAIL ${name}: ${error.message}`); }
  }
  console.log(`V69_G8_HISTORIAN_IMPORT_READERS passed=${scenarios.length - failed} failed=${failed} total=${scenarios.length}`);
  if (failed) process.exitCode = 1;
})();
