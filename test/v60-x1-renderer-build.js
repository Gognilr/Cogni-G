'use strict';

/** X1 防回潮：Vite 产物必须是本地、无框架、且保留原 window 全局契约。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'src/renderer/index.html');
const sourcePath = path.join(root, 'src/renderer/ts/data-point-badges.ts');
const legacyPath = path.join(root, 'src/renderer/pages/data-point-badges.js');
const outputPath = path.join(root, 'src/renderer/assets/v6-renderer.js');
const configPath = path.join(root, 'vite.renderer.config.ts');
const packagePath = path.join(root, 'package.json');
const releaseBuildPath = path.join(root, 'scripts/ml-release-build.js');

function read(file) { return fs.readFileSync(file, 'utf8'); }

assert(fs.existsSync(configPath), 'X1 必须保留独立 Vite 渲染构建配置');
assert(fs.existsSync(sourcePath), 'X1 迁移后的 TypeScript 源文件缺失');
assert(!fs.existsSync(legacyPath), '已迁移 helper 不得保留可被误加载的旧 JS 源文件');

const pkg = JSON.parse(read(packagePath));
assert.strictEqual(typeof pkg.scripts['renderer:build'], 'string', '必须提供 renderer:build');
assert.strictEqual(typeof pkg.scripts['renderer:check'], 'string', '必须提供 renderer:check');
assert(pkg.scripts.build.includes('renderer:build'), '常规 build 必须先编译渲染层');
const distBuildsRenderer = pkg.scripts.dist.includes('npm run build')
  || (pkg.scripts.dist.includes('ml-release-build.js') && /run\(npm,\s*\['run',\s*'build'\]\)/.test(read(releaseBuildPath)));
assert(distBuildsRenderer, '打包必须直接或通过受控发布器消费含渲染产物的 build');
assert(pkg.scripts.dev.includes('npm run build'), 'dev 必须先刷新编译产物，不能加载陈旧 bundle');
assert(`${pkg.scripts.verify || ''} ${pkg.scripts['verify:body'] || ''}`.includes('renderer:check'), 'verify 必须覆盖渲染构建与专项守卫');
assert(pkg.devDependencies && pkg.devDependencies.vite, 'Vite 必须是开发依赖，不能进入运行时依赖');
assert(Array.isArray(pkg.build.files) && pkg.build.files.includes('src/renderer/**/*'), 'electron-builder 必须随包携带本地渲染产物');

const source = read(sourcePath);
assert(/window\.dataPointBadges\s*=/.test(source), 'TS 源必须维持 window.dataPointBadges 契约');
assert(!/from\s+['"](?:react|vue|lit|@lit|angular)/i.test(source), 'B 档不得引入运行时框架或 Web Components 助手');

const html = read(htmlPath);
assert(/<script\s+src="assets\/v6-renderer\.js"><\/script>/.test(html), 'HTML 必须实际加载固定的本地 Vite 编译产物');
assert(!html.includes('pages/data-point-badges.js'), 'HTML 不得继续加载已迁移的旧 helper');
assert(html.indexOf('assets/v6-renderer.js') < html.indexOf('pages/evidence-drawer.js'), '编译产物必须先于依赖 dataPointBadges 的 evidence drawer 加载');
assert(fs.existsSync(outputPath), 'Vite 未生成固定的 Electron 本地渲染产物');

const output = read(outputPath);
assert(/dataPointBadges/.test(output), '编译产物必须包含全局 dataPointBadges 契约');
assert(!/localhost|127\.0\.0\.1|vite dev server/i.test(output), '产物不得依赖开发服务器');
assert(!/^\s*import\s/m.test(output), 'IIFE 产物不得留下运行时 ESM import');

const browserWindow = {
  t: (key) => `EN:${key}`,
  escapeHtml: (value) => String(value).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
};
vm.runInNewContext(output, { window: browserWindow });
assert.strictEqual(typeof browserWindow.dataPointBadges.renderDataPointBadges, 'function', 'IIFE 必须在传统 script 环境挂载 helper');
assert.strictEqual(browserWindow.dataPointBadges.labelValueKind('OBSERVED'), 'EN:实测', 'helper 必须保留 i18n 契约');
assert(browserWindow.dataPointBadges.renderDataPointBadges({ valueKind: '<x>' }).includes('&lt;x&gt;'), 'helper 必须保留 HTML 转义契约');
console.log('X1 renderer build contract passed');
