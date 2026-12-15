'use strict';

// W5-1 / Q203: observe the first stored owner, not just the post-transaction row.
// Standalone Electron fixture; no production trigger, schema or authorization changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w51-owner-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require('../dist/main/database');
    database.initDatabase(path.join(dir, 'owner.db'));
    const db = database.getDatabase();
    const { graphRepository: graph } = require('../dist/repositories/graph-repository');
    db.exec(`
      CREATE TEMP TABLE owner_events (operation TEXT, code TEXT, owner TEXT, bound REAL);
      CREATE TEMP TRIGGER observe_field_insert AFTER INSERT ON main.field_dictionary BEGIN
        INSERT INTO owner_events VALUES ('insert', NEW.field_code, NEW.process_code, NEW.safe_range_min);
      END;
      CREATE TEMP TRIGGER observe_field_update AFTER UPDATE OF process_code, safe_range_min ON main.field_dictionary BEGIN
        INSERT INTO owner_events VALUES ('update', NEW.field_code, NEW.process_code, NEW.safe_range_min);
      END;
    `);
    const events = code => db.prepare('SELECT * FROM owner_events WHERE code=? ORDER BY rowid').all(code);
    const save = (field_code, options = {}) => graph.upsertField({ field_code, field_name: field_code, ...options });
    const raw = 'w51_temperature';
    const alias = 'BETA__' + raw;
    const alpha = { process_code: 'ALPHA', safe_range_min: 0, aliases_json: '["温度"]' };
    const beta = { process_code: 'BETA', safe_range_min: 1 };
    const first = save(raw, alpha);
    assert.equal(first.field_code, raw);
    assert.deepEqual(events(raw)[0], { operation: 'insert', code: raw, owner: 'ALPHA', bound: 0 });
    assert.equal(save(raw, beta).field_code, alias);
    assert.deepEqual(events(alias)[0], { operation: 'insert', code: alias, owner: 'BETA', bound: 1 });
    assert.equal(save(raw, { ...beta, field_name: 'B2' }).field_code, alias);
    assert.equal(save(alias, { ...beta, field_name: 'B3' }).field_code, alias);
    assert.equal(graph.getField(alias).field_name, 'B3');
    assert.deepEqual(graph.getField(raw), first);
    assert.equal(save(raw, { field_name: 'A2' }).process_code, 'ALPHA');
    assert.equal(graph.getField(raw).aliases_json, alpha.aliases_json);
    assert.equal(events(alias).filter(e => e.operation === 'insert').length, 1);
    assert(events(raw).every(e => e.owner === 'ALPHA'));
    assert(events(alias).every(e => e.owner === 'BETA'));
    console.log('PASS first stored owner, same-owner edits, cross-process namespace, omitted owner');

    for (const [code, options] of [['w51_omitted', {}], ['w51_null', { process_code: null }]]) {
      assert.equal(save(code, options).process_code, null);
      assert.deepEqual(events(code), [{ operation: 'insert', code, owner: null, bound: null }]);
      // A new bound and an explicit claim must be observed in the same row image.
      assert.equal(save(code, beta).process_code, 'BETA');
      assert.deepEqual(events(code)[1], { operation: 'update', code, owner: 'BETA', bound: 1 });
      assert.equal(save(code, { process_code: null }).process_code, null);
      assert.equal(events(code).at(-1).owner, null);
    }
    console.log('PASS shared fields, atomic claim and explicit clear');

    for (const owner of ['GAMMA', null]) {
      const key = 'w51_collision_' + (owner || 'shared');
      const occupied = 'BETA__' + key;
      const source = save(key, alpha);
      const third = save(occupied, { process_code: owner, safe_range_min: 4 });
      assert.throws(() => save(key, beta), /字段编码冲突/);
      assert.deepEqual(graph.getField(key), source);
      assert.deepEqual(graph.getField(occupied), third);
      assert.equal(events(occupied).length, 1);
    }
    console.log('PASS derived namespace occupied by a third or shared field: no overwrite');

    db.exec(`CREATE TEMP TRIGGER fail_late BEFORE UPDATE OF aliases_json ON main.field_dictionary
      BEGIN SELECT RAISE(ABORT,'W51_ROLLBACK'); END;`);
    const original = graph.getField(raw);
    const before = events(raw);
    assert.throws(() => save(raw, { ...alpha, safe_range_min: 3, process_code: null }), /W51_ROLLBACK/);
    assert.deepEqual(graph.getField(raw), original);
    assert.deepEqual(events(raw), before);
    assert.throws(() => save('w51_failed', alpha), /W51_ROLLBACK/);
    assert(!graph.getField('w51_failed'));
    assert.deepEqual(events('w51_failed'), []);
    console.log('PASS late failure rolls back field + observer for insert and update');
  } finally {
    try { database?.closeDatabase(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
