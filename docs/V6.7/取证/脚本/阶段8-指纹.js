/**
 * 阶段 8 · userData 指纹（Z1 的「一个字节没动」判据）
 *
 * 用法：node 阶段8-指纹.js <标签> [目录]   目录缺省＝活动 userData
 *
 * 取 sha256 的（应用关闭后静止，逐位比才有信息量）：
 *   chemical-decision.db / -wal / -shm（按存在性整组登记）、chemical-decision-archive.db、
 *   backup-trust-anchor.v1.enc、ml/ 下全部文件（递归清单）
 * 只记存在性、不取 sha256 的（每次启动都变，拿来逐位比必然假红）：
 *   Cache / Code Cache / GPUCache / Session Storage / Network / blob_storage /
 *   DevToolsActivePort / Preferences / window-state.json / DIPS / Local Storage 等
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LABEL = process.argv[2];
if (!LABEL) { console.error('缺少标签'); process.exit(2); }
const DIR = process.argv[3] || path.join(process.env.APPDATA, '工智策');

const HASHED_FILES = [
  'chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm',
  'chemical-decision-archive.db', 'chemical-decision-archive.db-wal', 'chemical-decision-archive.db-shm',
  'backup-trust-anchor.v1.enc', 'shared-ui-preferences.json', 'uninstall-data-dir.txt',
];
const HASHED_DIRS = ['ml'];
const VOLATILE = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'Session Storage', 'Local Storage', 'Network', 'blob_storage', 'Shared Dictionary',
  'DevToolsActivePort', 'Preferences', 'window-state.json', 'DIPS', 'Local State',
  'SharedStorage', 'logs', 'db-snapshots'];

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function walk(base, rel, out) {
  const abs = path.join(base, rel);
  if (!fs.existsSync(abs)) return;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const r = path.join(rel, e.name).split(path.sep).join('/');
    if (e.isDirectory()) walk(base, r, out);
    else if (e.isFile()) out.push({ 路径: r, 字节: fs.statSync(path.join(base, r)).size, sha256: sha(path.join(base, r)) });
  }
}

const 文件 = [];
for (const f of HASHED_FILES) {
  const p = path.join(DIR, f);
  文件.push(fs.existsSync(p)
    ? { 路径: f, 存在: true, 字节: fs.statSync(p).size, sha256: sha(p) }
    : { 路径: f, 存在: false });
}
const ml = [];
for (const d of HASHED_DIRS) walk(DIR, d, ml);
ml.sort((a, b) => a.路径.localeCompare(b.路径));

const 易变项 = VOLATILE.map(v => ({ 名: v, 存在: fs.existsSync(path.join(DIR, v)) }));

const out = {
  标签: LABEL, 时刻: new Date().toISOString(), 目录: DIR, 目录存在: fs.existsSync(DIR),
  逐位判据_文件: 文件,
  逐位判据_ml: { 文件数: ml.length, 清单sha256: crypto.createHash('sha256').update(JSON.stringify(ml)).digest('hex'), 清单: ml },
  仅存在性_易变项: 易变项,
  顶层条目: fs.existsSync(DIR) ? fs.readdirSync(DIR).sort() : [],
};
out.总指纹 = crypto.createHash('sha256')
  .update(JSON.stringify({ f: out.逐位判据_文件, m: out.逐位判据_ml.清单sha256 })).digest('hex');

const dstDir = path.join(__dirname, '..', '运行产物');
fs.mkdirSync(dstDir, { recursive: true });
fs.writeFileSync(path.join(dstDir, `阶段8-指纹-${LABEL}.json`), JSON.stringify(out, null, 2), 'utf8');
console.log(`标签=${LABEL} 目录=${DIR}`);
console.log(`总指纹=${out.总指纹}`);
console.log(`ml 文件数=${out.逐位判据_ml.文件数} 清单sha256=${out.逐位判据_ml.清单sha256}`);
for (const f of out.逐位判据_文件) console.log(`  ${f.存在 ? f.sha256.slice(0, 16) + ' ' + f.字节 : '(不存在)'}  ${f.路径}`);
