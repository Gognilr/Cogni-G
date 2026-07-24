#!/usr/bin/env node
/* eslint-disable */
/**
 * V6.0 · 存量库升级前置：非核心退役模块（DOE / HAZOP / MOC / 实验）数据**先导出后清空**。
 *
 * 为何需要它：v43 迁移「非空即中止」（Q4 评审结论，防在自动迁移期静默删数据）。凡在 V6.0 之前
 * 已积累过这四类数据的库（本机开发库、现场部署库）一旦升级就撞 v43 预检、整包回滚、应用拒启。
 * 本工具是**唯一被批准的**逃生路径——由操作员显式运行（≠ 自动迁移期删除，故不违反"禁静默删"）：
 *   ① 把仍存在且非空的退役表整表导出成带时间戳的 JSON 存档（现场数据兜底，绝不真丢）；
 *   ② 清空这些表的行（仅清行、不删表——删表仍留给下一次启动的 v43 迁移，保持删表序唯一权威）；
 *   ③ 重启应用，v43 预检见空表即放行，升级完成。
 * 清行/导出逻辑复用 db-migrations 的 collectRetiredNonCoreRows / dumpRetiredNonCoreRows /
 * purgeRetiredNonCoreRows（裁定 5：退役表清单只有一处事实源）；本脚本只做"开裸库 → 调用 → 落文件 → 定退出码"。
 *
 * 运行环境 = **electron**（同 audit:verify-chain 惯例）：better-sqlite3 原生模块按 Electron ABI 编译，
 * 且默认库路径来自 app.getPath('userData')，脱离 Electron 无法定位真实库。
 * ⚠ 与 audit-chain-verify.js 不同，本脚本**用 new Database() 裸开库、绝不走 initDatabase()**——
 * 因为 initDatabase() 自身会触发迁移、正是那个在存量库上会中止的 v43，链式自锁。裸开库不迁移，才能先清场。
 *
 * 用法：
 *   npm run build
 *   npm run db:retire-noncore                       # 预演：只报告将导出/清空哪些表多少行，不改库（默认安全）
 *   npm run db:retire-noncore -- --confirm           # 真正执行：导出 JSON + 清空行
 *   npm run db:retire-noncore -- --db=D:/tmp/x.db --confirm
 *   npm run db:retire-noncore -- --json              # 机器可读输出
 *
 * 退出码：0 = 无残留或（预演/执行）成功；2 = 脚本/开库失败。
 */
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { db: null, json: false, confirm: false };
  for (const s of argv.slice(1)) {
    if (s.startsWith('--db=')) a.db = s.slice(5);
    else if (s === '--json') a.json = true;
    else if (s === '--confirm') a.confirm = true;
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
  let Database, migMod, dbMod;
  try {
    Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    migMod = require(path.join(ROOT, 'dist/main/db-migrations'));
    dbMod = require(path.join(ROOT, 'dist/main/database'));
  } catch (e) {
    console.error('✗ 加载 dist/ 失败（请先 npm run build）：' + e.message);
    return finish(2);
  }

  let dbPath, db;
  let affected, exportPath = null, purged = 0, userVersion;
  try {
    dbPath = args.db || dbMod.getDatabasePath();
    if (!fs.existsSync(dbPath)) {
      console.error('✗ 数据库文件不存在：' + dbPath);
      return finish(2);
    }
    db = new Database(dbPath); // 裸开库、不迁移（见文件头注释）
    userVersion = db.pragma('user_version', { simple: true });
    affected = migMod.collectRetiredNonCoreRows(db);

    if (affected.length === 0) {
      if (!args.json) {
        console.log('');
        console.log('退役模块残留检查（v43 升级前置）');
        console.log('  数据库    : ' + dbPath + '（user_version=' + userVersion + '）');
        console.log('  结论      : ✓ 无退役模块残留行，库可直接升级（或已完成 v43 迁移）。');
        console.log('');
      } else {
        console.log(JSON.stringify({ db: dbPath, user_version: userVersion, affected: [], purged: 0, export: null }, null, 2));
      }
      db.close();
      return finish(0);
    }

    if (args.confirm) {
      const dump = migMod.dumpRetiredNonCoreRows(db);
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      exportPath = path.join(path.dirname(dbPath), `retired-noncore-export-v${userVersion}-${ts}.json`);
      fs.writeFileSync(exportPath, JSON.stringify({
        db: dbPath, user_version: userVersion, exported_at: new Date().toISOString(), tables: dump,
      }, null, 2), 'utf8');
      purged = migMod.purgeRetiredNonCoreRows(db);
    }
    db.close();
  } catch (e) {
    try { if (db) db.close(); } catch (_) {}
    console.error('✗ 处理数据库失败：' + (e && e.message ? e.message : String(e)));
    return finish(2);
  }

  const totalRows = affected.reduce((s, x) => s + x.rows, 0);
  if (args.json) {
    console.log(JSON.stringify({
      db: dbPath, user_version: userVersion, affected, total_rows: totalRows,
      confirmed: args.confirm, purged, export: exportPath,
    }, null, 2));
  } else {
    console.log('');
    console.log('退役模块残留处理（v43 升级前置）');
    console.log('  数据库    : ' + dbPath + '（user_version=' + userVersion + '）');
    console.log('  待处理表  : ' + affected.length + ' 张，共 ' + totalRows + ' 行');
    for (const a of affected) console.log('              - ' + a.table + '：' + a.rows + ' 行');
    if (args.confirm) {
      console.log('  已导出至  : ' + exportPath);
      console.log('  已清空    : ' + purged + ' 行');
      console.log('  下一步    : 重启应用，v43 迁移见空表即放行，升级完成。');
    } else {
      console.log('  当前为预演（未改库）。确认无误后加 --confirm 执行：');
      console.log('              npm run db:retire-noncore -- --confirm');
    }
    console.log('');
  }
  finish(0);
}).catch((e) => {
  console.error('✗ 脚本异常：' + (e && e.message ? e.message : String(e)));
  finish(2);
});
