#!/usr/bin/env node
/* eslint-disable */
/**
 * TC64-PROC-DUP① · 工艺一致性门（现场巡检 / CI 用）。
 *
 * 守的是能力，不是某一份实机数据："活跃的 `cp_graph_nodes` 行不得引用一个
 * `process_defs` 里不存在的 `process_code`"——不管这些孤儿行是怎么来的（本轮登记的
 * 7 个 `alkylation` 节点、以后任何写入路径产生的新孤儿都一样命中）。
 *
 * 检测逻辑复用 `src/main/db-seeds-demo.ts` 的 `findOrphanProcessGraphNodes`（唯一实现），
 * 本脚本不重写一份 SQL——两处各写一份迟早会漂移出不一致的判定口径。
 *
 * list.md 给的是"外键或启动期自检，二选一"；本项目选**启动期自检**：
 * `cleanupOrphanProcessGraphData` 已接进 `seedNeedleCokeOperationalDemo`，
 * 每次 `initDatabase()`（=每次应用启动/本脚本开库）都会先自动修复一遍，
 * 所以本脚本执行到检查步骤时，正常情况下永远是绿的——这正是"自检"该有的效果，
 * 不是脚本没检测到东西。--fix 仅用于显式语义或修复逻辑本身被绕过时的兜底复跑。
 *
 * 用法：
 *   npm run build
 *   node scripts/process-data-consistency-gate.js                     # 校验当前安装实例的库（userData）
 *   node scripts/process-data-consistency-gate.js -- --db=D:/tmp/x.db  # 校验指定库副本
 *   node scripts/process-data-consistency-gate.js -- --fix            # 开库后显式再跑一遍修复（幂等，通常无操作）
 *   node scripts/process-data-consistency-gate.js -- --json           # 机器可读输出
 *
 * 退出码：0 = 一致（无孤儿）；1 = 存在孤儿工艺节点（首批明细已打印）；2 = 脚本/开库失败。
 * ⚠ 开库走 initDatabase()，与应用启动同路径（含迁移与种子/自检）；只读校验请先复制库文件
 *   再 --db= 指向副本，避免在巡检时改动现场库。
 */
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { db: null, json: false, fix: false };
  for (const s of argv.slice(1)) {
    if (s.startsWith('--db=')) a.db = s.slice(5);
    else if (s === '--json') a.json = true;
    else if (s === '--fix') a.fix = true;
  }
  return a;
}

function finish(code) {
  // 记忆教训：app.quit() 会吞退出码，必须显式 process.exit。
  try { process.exitCode = code; } catch (_) {}
  try { app.exit(code); } catch (_) {}
  setTimeout(() => { try { process.exit(code); } catch (_) {} }, 300);
}

app.whenReady().then(() => {
  const args = parseArgs(process.argv);
  let dbMod, seedsMod;
  try {
    dbMod = require(path.join(ROOT, 'dist/main/database'));
    seedsMod = require(path.join(ROOT, 'dist/main/db-seeds-demo'));
  } catch (e) {
    console.error('✗ 加载 dist/ 失败（请先 npm run build）：' + e.message);
    return finish(2);
  }

  let dbPath, db;
  try {
    dbPath = args.db || dbMod.getDatabasePath();
    db = dbMod.initDatabase(dbPath);
  } catch (e) {
    console.error('✗ 开库失败：' + e.message);
    return finish(2);
  }

  try {
    if (args.fix) {
      const fixResult = seedsMod.cleanupOrphanProcessGraphData(db);
      if (!args.json) {
        console.log(`[--fix] 本次修复处置 process_code=${JSON.stringify(fixResult.orphanProcessCodes)}，` +
          `软删节点 ${fixResult.deactivatedNodeIds.length} 个、边 ${fixResult.deactivatedEdgeIds.length} 条`);
      }
    }

    const orphans = seedsMod.findOrphanProcessGraphNodes(db);

    if (args.json) {
      console.log(JSON.stringify({ db: dbPath, orphan_count: orphans.length, orphans }, null, 2));
    } else if (orphans.length === 0) {
      console.log(`✓ 工艺一致性门通过：库 ${dbPath} 无孤儿工艺节点`);
    } else {
      console.error(`✗ 工艺一致性门未通过：发现 ${orphans.length} 个活跃节点引用了 process_defs 里不存在的 process_code`);
      const byProcess = new Map();
      for (const o of orphans) {
        if (!byProcess.has(o.process_code)) byProcess.set(o.process_code, []);
        byProcess.get(o.process_code).push(o);
      }
      for (const [processCode, nodes] of byProcess) {
        console.error(`  · process_code=${processCode}（${nodes.length} 个节点，process_defs 无此工艺）`);
        for (const n of nodes) console.error(`      - ${n.node_id}  ${n.node_code || ''}  ${n.display_name}`);
      }
      console.error('修复：运行本脚本时加 --fix，或直接重启应用（seedNeedleCokeOperationalDemo 每次启动都会自检修复）。');
    }

    return finish(orphans.length === 0 ? 0 : 1);
  } catch (e) {
    console.error('✗ 一致性检查执行失败：' + (e && e.message));
    return finish(2);
  }
});
