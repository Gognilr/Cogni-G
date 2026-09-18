/**
 * M8 任务行动作诊断：把任务中心那张表**真实渲染出来的东西**打出来。
 *
 * 起因：J54 修完（结案任务不再隐藏「移入回收站」，且已验证进了安装包），
 * 取证脚本仍然报「任务行里找不到 task.menuSoftArchive」。
 * `clickRow` 在"行没找到"和"行里没这个动作"两种情况下报的是同一句话，
 * 分不出是哪一种——先把行、状态、筛选器和每行的动作全打出来再说。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm8-task-row-actions.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(4000);
    await lib.gotoPage(win, 'page-task-center');
    await win.waitForTimeout(6000);

    rec.页面 = await win.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('tbody tr')).map(tr => ({
        文本: (tr.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
        动作: Array.from(tr.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      }));
      const filters = Array.from(document.querySelectorAll('select, [data-action*="Filter"], [data-action*="filter"]'))
        .map(el => ({ id: el.id || null, action: el.getAttribute('data-action'), value: el.value || null }));
      return {
        行数: rows.length, 行: rows, 筛选器: filters,
        筛选状态: typeof window.taskListFilter !== 'undefined' ? window.taskListFilter : null,
        正文片段: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
      };
    });
    save();

    // 展开一行的「更多操作」菜单后再看一次——菜单项是懒渲染还是一直在 DOM 里？
    rec.展开后 = await win.evaluate(() => {
      const tr = document.querySelector('tbody tr');
      if (!tr) return null;
      const more = tr.querySelector('[data-action="task.toggleMenu"]');
      if (more) more.click();
      return {
        该行动作: Array.from(tr.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
        下拉是否存在: !!tr.querySelector('.task-dropdown'),
        下拉HTML片段: (tr.querySelector('.task-dropdown') || {}).innerHTML
          ? tr.querySelector('.task-dropdown').innerHTML.slice(0, 500) : null,
      };
    });
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
