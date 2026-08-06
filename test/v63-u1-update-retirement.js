'use strict';

/**
 * V6.3 U1：自动更新正式退役门。
 *
 * 退役不是把当前“仅暂存”的实现继续留着，而是从产品入口、preload、主进程
 * handler 和服务层同时移除 apply/verify/rollback/listHistory；版本展示单独归
 * 入 app 命名空间，生产安装只保留人工批准的签名安装流程。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const exists = (relative) => fs.existsSync(path.join(ROOT, relative));

const systemSrc = read('src/main/ipc/system.ts');
const preloadSrc = read('src/main/preload.ts');
const settingsSrc = read('src/renderer/pages/page-settings.js');
const appSrc = read('src/renderer/app.js');
const servicesIndexSrc = read('src/services/index.ts');
const settingsRepoSrc = read('src/repositories/settings-repository.ts');
const localeSrc = read('src/renderer/locales/en.js');
const listSrc = read('docs/V6.3/list.md');
const packageJson = JSON.parse(read('package.json'));
const reportSrc = read('test/generate-report.js');

assert.strictEqual(exists('src/services/offline-update-service.ts'), false, '自动更新服务文件必须退役');
assert.doesNotMatch(servicesIndexSrc, /offline-update-service/, '服务索引不得导出已退役更新服务');
['update:getVersion', 'update:getDisplayVersion', 'update:verify', 'update:apply', 'update:rollback', 'update:listHistory']
  .forEach((channel) => {
    assert.doesNotMatch(systemSrc, new RegExp(channel.replace(':', '\\:')), `主进程不得注册 ${channel}`);
    assert.doesNotMatch(preloadSrc, new RegExp(channel.replace(':', '\\:')), `preload 不得暴露 ${channel}`);
  });
assert.doesNotMatch(preloadSrc, /\n\s*update:\s*\{/, 'preload 不得保留 update 命名空间');
assert.match(systemSrc, /ipcMain\.handle\('app:getDisplayVersion'/, '版本展示必须迁移到 app 命名空间');
assert.match(preloadSrc, /getDisplayVersion:\s*async\s*\(\)[\s\S]*ipcRenderer\.invoke\('app:getDisplayVersion'\)[\s\S]*result\?\.ok/, 'app 命名空间必须保留版本展示并解包 IpcResult');
assert.match(appSrc, /window\.api\.app\.getDisplayVersion\(\)/, '状态栏必须使用 app 版本 API');
assert.doesNotMatch(settingsSrc, /window\.api\.update/, '设置页不得调用退役更新 API');
assert.doesNotMatch(settingsSrc, /renderUpdateTab|selectUpdateFile|verifyUpdatePackage|applyUpdate|rollbackUpdate|loadUpdateHistory/, '设置页不得保留自动更新控制器');
assert.match(settingsSrc, /key:\s*'release'/, '设置页必须保留版本与安装入口');
assert.match(settingsSrc, /自动更新已正式退役/, '设置页必须明确自动更新已退役');
assert.match(settingsSrc, /批准的 Windows 签名安装包/, '设置页必须保留人工签名安装流程说明');
assert.match(settingsSrc, /应用不提供自动回滚/, '设置页必须明确回退由部署人员执行');
assert.match(reportSrc, /自动更新[\s\S]*正式退役/, '报告生成器必须反映自动更新退役事实');
assert.doesNotMatch(reportSrc, /升级包数字签名[\s\S]*待排期/, '报告生成器不得继续把自动更新签名列为待排期');
['系统升级', '升级历史', '升级包文件 (.cdupdate)', '验证升级包', '应用升级', '回滚版本', '无效的升级包']
  .forEach((label) => assert.doesNotMatch(localeSrc, new RegExp(`"${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), `旧更新文案不得残留: ${label}`));
assert.doesNotMatch(settingsRepoSrc, /saveUpdateLog|listUpdateLogs|updateLogStatus/, '运行时不得继续写入或读取自动更新日志');
assert.match(listSrc, /\| U1 \| ✅ \|/, 'U1 仓库轴完成后必须在唯一状态源标记为 ✅');
assert.match(listSrc, /自动更新正式退役/, '唯一状态源必须记录 U1 退役事实');
assert.strictEqual(packageJson.scripts['test:v63-u1-update-retirement'], 'node test/v63-u1-update-retirement.js', 'U1 必须有具名门禁脚本');

console.log('V6.3 U1 update retirement gate passed');
