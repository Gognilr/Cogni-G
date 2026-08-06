#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const graph = fs.readFileSync(path.join(root, 'src/main/ipc/graph.ts'), 'utf8');
const catalog = fs.readFileSync(path.join(root, 'src/main/ipc/graph-catalog.ts'), 'utf8');

assert.match(graph, /import \{ registerGraphCatalogHandlers \} from ['"]\.\/graph-catalog['"]/);
assert.match(graph, /registerGraphCatalogHandlers\(ctx, requireGraphEdit\)/);

const channels = [
  'graph:listAreaDefs', 'graph:upsertAreaDef', 'graph:deleteAreaDef',
  'graph:listStageDefs', 'graph:upsertStageDef', 'graph:deleteStageDef',
  'graph:listProductDefs', 'graph:upsertProductDef', 'graph:deleteProductDef',
  'graph:listProductMetrics', 'graph:upsertProductMetric', 'graph:deleteProductMetric',
  'graph:listEquipmentClasses', 'graph:upsertEquipmentClass', 'graph:deleteEquipmentClass',
];
for (const channel of channels) {
  assert.strictEqual((catalog.match(new RegExp(`ipcMain\\.handle\\(['"]${channel}['"]`, 'g')) || []).length, 1, `${channel} must be registered once in graph-catalog`);
  assert.strictEqual((graph.match(new RegExp(`ipcMain\\.handle\\(['"]${channel}['"]`, 'g')) || []).length, 0, `${channel} must not remain in graph.ts`);
}

assert.ok((catalog.match(/requireGraphEdit\(capabilityToken\)/g) || []).length >= 8, 'catalog write handlers must reuse graph.edit capability gate');
assert.match(catalog, /getDatabase\(\)/);
assert.match(catalog, /graphRepository\.listEquipmentClasses\(\)/);

console.log(`V6.3 M1 graph registrar contract passed (${channels.length} channels)`);
