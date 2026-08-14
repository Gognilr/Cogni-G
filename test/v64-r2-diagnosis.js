'use strict';

/**
 * TC64-R2：模型治理 -> 异常诊断的真实 Electron 诊断 Tab 门禁。
 *
 * 该门直接启动当前应用并经真实 renderer/IPC 链路检查症状清单。
 * 在修复前，diag IPC 返回 { ok, data }，旧 renderer 读取 success，
 * 因而本门应观察到“症状清单加载失败”；这不是可接受的通过条件。
 * 用法：electron --no-sandbox test/v64-r2-diagnosis.js
 */
const { _electron } = require('playwright');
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
    await page.fill('#initDisplayName', ADMIN.displayName);
    await page.fill('#initUsername', ADMIN.username);
    await page.fill('#initPassword', ADMIN.password);
    await page.fill('#initPasswordConfirm', ADMIN.password);
    await page.click('#authSubmitBtn');
    await page.waitForFunction(() => {
      const hidden = (id) => {
        const el = document.getElementById(id);
        return !el || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 40000 });

    await page.evaluate(() => window.switchPage('page-ml-monitor'));
    await page.waitForTimeout(900);
    // 「异常诊断」属研究级 Tab，只有点开「高级分析」后才渲染（基础 4 个常显）。
    // 少了这一步，下面的 locator 必然超时——门会红在找不到元素上，
    // 看起来像页面没加载，实际是根本没展开到被测 Tab。
    // 进入页面时可能有全局模态（引导/提示）覆盖在上层，会拦截后续所有点击。
    // 关掉它而不是加长等待——等再久它也不会自己消失。
    await page.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      if (dlg && dlg.open) { if (typeof window.closeModal === 'function') window.closeModal(); else dlg.close(); }
    });
    await page.waitForTimeout(300);
    const advancedToggle = page.locator('[data-action="ml.toggleAdvanced"]').first();
    await advancedToggle.waitFor({ state: 'visible', timeout: 10000 });
    const diagnosisSelector = '[data-action="ml.switchTab"][data-action-args=\'["diagnosis"]\']';
    if (await page.locator(diagnosisSelector).count() === 0) {
      await advancedToggle.click();
      await page.waitForTimeout(600);
    }
    const diagnosisTab = page.locator(diagnosisSelector).first();
    await diagnosisTab.waitFor({ state: 'visible', timeout: 10000 });
    await diagnosisTab.click();
    await page.waitForTimeout(1200);

    const symptomState = await page.evaluate(() => ({
      text: document.getElementById('diagSymptomPanel')?.textContent || '',
      html: document.getElementById('diagSymptomPanel')?.innerHTML || '',
      groups: document.querySelectorAll('#diagSymptomPanel input[type="checkbox"]').length,
    }));
    assert(!/症状清单加载失败|加载失败/.test(symptomState.text),
      `症状清单仍进入失败分支：${JSON.stringify(symptomState)}`);

    const firstCheckbox = page.locator('#diagSymptomPanel input[type="checkbox"]').first();
    if (await firstCheckbox.count()) {
      await firstCheckbox.check();
      await page.click('#btnDiagRun');
      await page.waitForTimeout(1800);
      const result = await page.evaluate(() => ({
        text: document.getElementById('diagResultPanel')?.textContent || '',
        html: document.getElementById('diagResultPanel')?.innerHTML || '',
      }));
      assert(!/诊断失败|加载失败/.test(result.text), `诊断结果仍进入失败分支：${JSON.stringify(result)}`);
      assert(/证据等级|insufficient|evidence/i.test(result.text), `诊断结果缺少 evidence level 或明确降级结果：${JSON.stringify(result)}`);
    }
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
