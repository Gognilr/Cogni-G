/* V5.5 G4：正式产品展示版本不得退回 Electron 三段技术包版本或旧硬编码。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
function read(relative) { return fs.readFileSync(path.join(root, relative), 'utf8'); }

const productVersion = read('src/shared/product-version.ts');
assert.match(productVersion, /PRODUCT_DISPLAY_VERSION\s*=\s*'V1\.1\.5\.6'/);
assert.match(productVersion, /PRODUCT_SHORT_VERSION\s*=\s*'5\.6'/);

const appJs = read('src/renderer/app.js');
const indexHtml = read('src/renderer/index.html');
const settingsPage = read('src/renderer/pages/page-settings.js');
const systemIpc = read('src/main/ipc/system.ts');
const mainIndex = read('src/main/index.ts');

assert.match(appJs, /getDisplayVersion\(\)/);
assert.match(appJs, /window\.api\.app\.getDisplayVersion\(\)/);
assert.doesNotMatch(appJs, /window\._appVersion \|\| '2\.3\.1'/);
assert.match(indexHtml, /V1\.1\.5\.6（5\.6）/);
assert.match(settingsPage, /window\.api\.app\.getDisplayVersion\(\)/);
assert.match(settingsPage, /自动更新已正式退役/);
assert.match(systemIpc, /app:getDisplayVersion/);
assert.doesNotMatch(systemIpc, /update:(?:getVersion|getDisplayVersion|verify|apply|rollback|listHistory)/);
assert.match(systemIpc, /PRODUCT_VERSION_LABEL/);
assert.match(mainIndex, /工智策 \$\{PRODUCT_VERSION_LABEL\}/);
assert.match(mainIndex, /V5\.5 为研发任务战线代号/);

console.log('✓ V5.5 G4 正式产品展示版本静态契约通过');
