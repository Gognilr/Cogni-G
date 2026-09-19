/**
 * 阶段 8 · 程序侧普查（Z1 与 Z4 共用同一份口径）
 * 用法：node 阶段8-程序侧普查.js <标签>
 *
 * ⚠ perMachine=false：卸载只以当前 Windows 用户身份运行，能删的只有这个用户的
 *    %APPDATA% 与 HKCU。所以 HKLM 侧只做记录，不作为"必须删净"的判据。
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const LABEL = process.argv[2];
if (!LABEL) { console.error('缺少标签'); process.exit(2); }

const HOME = 'C:/Users/Administrator';
const 安装目录 = HOME + '/AppData/Local/Programs/CogniG';
const 用户数据 = HOME + '/AppData/Roaming/工智策';
const 旧包名目录 = HOME + '/AppData/Roaming/chemical-process-decision-client';
const 开始菜单 = HOME + '/AppData/Roaming/Microsoft/Windows/Start Menu/Programs';

function 递归文件(d, acc = []) {
  if (!fs.existsSync(d)) return acc;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) 递归文件(p, acc); else acc.push(p);
  }
  return acc;
}

// 卸载项实测挂在 HKCU 下这个 GUID 键，DisplayName 是中文「工智策 1.1.5」。
// 按 /f CogniG 过滤会整条漏判（第一版就把"卸载项还在"读成了"没有卸载项"），
// 按中文过滤又要踩控制台 GBK 编码坑 —— 故按确定的键名精确判存在性，纯 ASCII。
const UNINSTALL_KEY = '6e60d569-ba9d-5c26-a7e9-a24535ec66c0';
function 键存在(root) {
  try { execSync(`reg query "${root}\\${UNINSTALL_KEY}" >nul 2>nul`); return true; } catch { return false; }
}

const 快捷方式 = 递归文件(开始菜单)
  .filter(p => /\.lnk$/i.test(p) && (/CogniG/i.test(p) || p.includes('工智策')));

const 同名兄弟 = fs.existsSync(HOME + '/AppData/Roaming')
  ? fs.readdirSync(HOME + '/AppData/Roaming').filter(n => n.startsWith('工智策')) : [];

const out = {
  标签: LABEL, 时刻: new Date().toISOString(),
  安装目录: { 路径: 安装目录, 存在: fs.existsSync(安装目录), 文件数: 递归文件(安装目录).length },
  用户数据目录: { 路径: 用户数据, 存在: fs.existsSync(用户数据), 顶层条目数: fs.existsSync(用户数据) ? fs.readdirSync(用户数据).length : 0 },
  旧包名目录: { 路径: 旧包名目录, 存在: fs.existsSync(旧包名目录) },
  开始菜单快捷方式: 快捷方式,
  HKCU卸载项: { 键: UNINSTALL_KEY, 存在: 键存在('HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall') },
  HKLM卸载项_仅记录: { 键: UNINSTALL_KEY, 存在: 键存在('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall') },
  APPDATA下工智策开头目录: 同名兄弟,
};

const dst = path.join(__dirname, '..', '运行产物');
fs.mkdirSync(dst, { recursive: true });
fs.writeFileSync(path.join(dst, `阶段8-程序侧-${LABEL}.json`), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
