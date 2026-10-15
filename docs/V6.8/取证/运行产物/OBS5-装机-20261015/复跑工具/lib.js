'use strict';
// 装机态验证辅助：已安装 exe、独立 --user-data-dir、不注入任何 COGNIG_* / NODE_ENV。
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process');
const { _electron } = require('E:/GitHub/Cogni-G/node_modules/playwright');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const UD = 'E:\\CogniG-scratch\\pack-20261015\\ud';
const OUT = 'E:/GitHub/Cogni-G/docs/V6.8/取证/运行产物/OBS5-装机-20261015';
const DEMO = { username: 'v65_seed_admin', password: 'V65SeedAdmin@2026!' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !/^COGNIG_/i.test(k) && !['NODE_ENV', 'ELECTRON_RUN_AS_NODE', 'COGNIPLANT_TEST_ML_SERVICE_URL'].includes(k.toUpperCase())));
const killApp = () => {
  spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' });
  spawnSync('taskkill', ['/IM', 'ml_server.exe', '/T', '/F'], { stdio: 'ignore' });
};
async function launch({ clickFirstRun } = {}) {
  let clicker = null;
  if (clickFirstRun) {
    clicker = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      'E:\\CogniG-scratch\\pack-20261015\\click-first-run.ps1', '-Button', clickFirstRun], { stdio: ['ignore', 'pipe', 'pipe'] });
    clicker.out = ''; clicker.stdout.on('data', d => { clicker.out += d; });
  }
  const app = await _electron.launch({ executablePath: EXE, args: ['--user-data-dir=' + UD, '--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE), env: cleanEnv(), timeout: 240000 });
  const win = await app.firstWindow({ timeout: 240000 });
  const errors = []; win.on('pageerror', e => errors.push(String(e)));
  if (clicker) await new Promise(r => clicker.on('exit', r));
  return { app, win, errors, clicked: clicker ? clicker.out.trim() : null };
}
async function login(win, user = DEMO) {
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 240000 });
  await win.waitForTimeout(1500);
  await win.fill('#authUsername', user.username); await win.fill('#authPassword', user.password);
  await win.click('#authSubmitBtn');
  const hidden = id => win.waitForFunction(i => { const a = document.getElementById(i); return !a || getComputedStyle(a).display === 'none'; }, id, { timeout: 240000 });
  await hidden('authOverlay'); await hidden('startupOverlay');
  await win.evaluate(() => window.setTheme && window.setTheme('light'));
}
// 主进程内调用已安装包里的模块（只用于观察与本轮夹具设置，全部写入隔离用户目录）。
const main = (app, src, arg) => app.evaluate(async ({ app: a }, { src, arg }) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const dist = (...p) => req(req('path').join(a.getAppPath(), 'dist', ...p));
  return await new Function('dist', 'arg', 'return (async () => {' + src + '})()')(dist, arg);
}, { src, arg });
const shot = async (win, name) => { const d = path.join(OUT, 'screenshots'); fs.mkdirSync(d, { recursive: true }); await win.screenshot({ path: path.join(d, name + '.png') }); };
const record = (name, data) => fs.writeFileSync(path.join(OUT, name + '.json'), JSON.stringify(data, null, 2));
module.exports = { EXE, UD, OUT, DEMO, launch, login, main, shot, record, killApp };
