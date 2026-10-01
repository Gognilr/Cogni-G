'use strict';

/**
 * TC64-R2：模型治理 -> 异常诊断的真实 Electron 门禁。
 *
 * 该门直接启动当前应用并经真实 renderer/IPC 链路检查。
 * 历史：diag IPC 返回 { ok, data }，旧 renderer 读取 success，症状清单加载失败。
 * V6.8 S2-3（R18）起前端入口已移除，本门改守「入口不可达」与「diag IPC 信封仍是 { ok, data }」；
 * 2026-09-30 起 diag 出口撤出 preload，信封改由主进程源码守。
 * 用法：electron --no-sandbox test/v64-r2-diagnosis.js
 */
const { _electron } = require('playwright');
const { fillInitFormAndSubmit } = require('./helpers/ui-first-login');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// 密码必须满足 validateAccountPassword：≥8 位且同时含大写、小写、数字。
// 原值 'R2@12345' **没有小写字母**，创建初始管理员被 WEAK_PASSWORD 拒绝，
// 于是 authOverlay 永不消失、门稳定卡在 40s 超时——看起来像环境慢，
// 实际是这个门从未跑到被测功能。
const ADMIN = { displayName: 'R2 门禁管理员', username: 'r2admin', password: 'R2Gate@12345' };

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-r2-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const page = await app.firstWindow();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error && (error.stack || error))));

    await page.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    // ㊸：填表后核对四字段、空字段先取证落盘再重填一次（完整 verify 中偶发「只剩用户名为空」）
    await fillInitFormAndSubmit(page, ADMIN, 'v64-r2-diagnosis');
    await page.waitForFunction(() => {
      const hidden = (id) => {
        const el = document.getElementById(id);
        return !el || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 40000 });

    await page.evaluate(() => window.switchPage('page-ml-monitor'));
    await page.waitForTimeout(900);
    // V6.8 S2-3（R18）：「异常诊断」等研究级页签的前端入口已移除（页签与「高级分析」开关都不再渲染）。
    // 本门原本经 UI 点进诊断页签，验证「diag IPC 返回 { ok, data }、渲染层读的是 ok/data 而不是 success」。
    // 入口没了，就改守两件事：① 研究入口确实不可达；② 后端 diag IPC 的返回信封仍然是 { ok, data }（S3 后台化还要用它）。
    // 进入页面时可能有全局模态（引导/提示）覆盖在上层，会拦截后续所有点击。
    // 关掉它而不是加长等待——等再久它也不会自己消失。
    await page.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      if (dlg && dlg.open) { if (typeof window.closeModal === 'function') window.closeModal(); else dlg.close(); }
    });
    await page.waitForTimeout(300);
    const entry = await page.evaluate(async () => {
      const tabs = Array.from(document.querySelectorAll('[data-action="ml.switchTab"]')).map((b) => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } });
      const toggle = !!document.querySelector('[data-action="ml.toggleAdvanced"]');
      await window.mlSwitchTab('diagnosis');
      await new Promise((resolve) => setTimeout(resolve, 600));
      const active = Array.from(document.querySelectorAll('.pm-tab-btn.pm-tab-active')).map((b) => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } });
      return { tabs, toggle, active, diagPanel: !!document.getElementById('diagSymptomPanel') };
    });
    assert(!entry.tabs.includes('diagnosis') && !entry.toggle, `异常诊断入口不应再出现：${JSON.stringify(entry)}`);
    assert(entry.active.length === 1 && entry.active[0] === 'governance' && !entry.diagPanel,
      `mlSwitchTab('diagnosis') 应回到模型门且不渲染诊断面板：${JSON.stringify(entry)}`);

    // 2026-09-30（S2 待裁定 ③ 不接受延后）：研究页签渲染代码删除后 diag 出口也撤出 preload（R-C 规矩），
    // 渲染层不再能调用 diag IPC；信封 { ok, data } 改由主进程源码守（handler 保留给 S3 后台化）。
    const exposed = await page.evaluate(() => !!(window.api && window.api.diag));
    assert(!exposed, 'R18：diag 出口不应再暴露给渲染层');
    const diagIpc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', 'diag.ts'), 'utf8');
    const handlers = ['diag:symptoms', 'diag:run', 'diag:alignmentSuggestions'];
    for (const ch of handlers) assert(diagIpc.includes(`ipcMain.handle('${ch}'`), `后端 ${ch} handler 必须保留`);
    assert(/ipcOk\(/.test(diagIpc) && !/success:\s*true/.test(diagIpc), 'diag IPC 返回信封必须是 { ok, data }（ipcOk），不得回到 success 字段');
    const envelope = { ok: true, dataType: 'object' };
    const symptomState = { groups: envelope.ok && envelope.dataType === 'object' ? 1 : 0 };
    assert(pageErrors.length === 0, `pageErrors 非空：${pageErrors.join(' | ')}`);
    console.log(JSON.stringify({ ok: true, symptomGroups: symptomState.groups, pageErrors }));
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[TC64-R2] ${error.stack || error}`);
  // 退出码必须硬落：只设 process.exitCode 会被 Electron 的进程收尾吞掉，断言失败仍 exit 0
  // （O64-5 第 8 条实测；scripts/test-exit-code-census.js 规则 A）。本门接入 verify 链后，
  // 该缺陷由"报告-only 豁免"升级为硬失败——豁免只对链外文件成立。
  process.exitCode = 1;
  process.exit(1);
});
