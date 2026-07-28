'use strict';

const assert = require('node:assert/strict');
const { app } = require('electron');

async function main() {
  assert.equal(process.versions.electron, '43.2.0', '运行时 Electron 版本不匹配');
  assert.equal(process.versions.electron.split('.')[0], '43', '运行时 Electron major 不匹配');

  // 此 require 必须在 Electron 的 Node ABI 下成功；npm ci 后由 @electron/rebuild 强制重建。
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  try {
    const row = db.prepare('SELECT 43 AS electron_major').get();
    assert.equal(row.electron_major, 43);
  } finally {
    db.close();
  }

  console.log(JSON.stringify({
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    betterSqlite3: require('better-sqlite3/package.json').version,
  }));
}

app.whenReady()
  .then(main)
  .then(() => app.quit())
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
