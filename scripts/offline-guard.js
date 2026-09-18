#!/usr/bin/env node
/**
 * offline-guard.js（Q6：单机离线守卫，2026-07-23）
 *
 * 背景：CLAUDE.md 永久规则 #6 与「单机·非实时」红线要求本系统绝不接入工业现场系统
 * （DCS/PLC/SCADA/Historian/LIMS/MES/ERP 等），也不做任何在线采集/订阅/回写。本门把
 * TC-RUNTIME-004（工业系统网络能力零存在）与 TC-SAFE-001（系统不得连接或控制工业系统）
 * 两条 P0 验收用例自动化，接入 `npm run verify`，命中即阻断合并。
 *
 * 白名单（唯二允许的对外/进程间通信）：
 *   1. 用户配置的大模型 API 调用（model_providers / external-model-call-service 走 http(s) 出站，
 *      目标地址由用户配置，不是工智策硬编码的工业系统端点）；
 *   2. 本机 ML 服务（127.0.0.1:17765，同机进程通信，非网络采集）。
 * 除此之外，任何工业现场网络客户端/协议库/在线 Adapter/订阅回写代码一律标红。
 *
 * 扫描面：
 *   A. package.json + ml/requirements.txt —— 依赖名黑名单（Modbus/OPC-UA/MQTT/BACnet/S7 等）；
 *   B. src/ 源码 —— import/require 黑名单库 + 工业协议关键词（case-insensitive）；
 *   C. src/ 源码 —— 已知工业系统专名（DCS/PLC/SCADA/Historian/LIMS/MES/ERP）在网络/连接
 *      语境下出现（避免误伤文档注释里"不接入 XX"这类否定陈述——见 NEGATION_RE）。
 *
 * 用法：
 *   node scripts/offline-guard.js
 *
 * 注意：本门是「零信任白名单」式黑名单扫描，不能穷尽所有可能的库名。新增网络类依赖时
 * 若本门未命中，仍须人工核对是否违反单机离线红线——技术页面见 docs/V6.0/list.md Q6。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// A. 依赖名黑名单：工业现场协议 / 在线采集 SDK 常见 npm / pip 包名
// ---------------------------------------------------------------------------
const BANNED_DEP_PATTERNS = [
  /modbus/i,
  /opcua/i,
  /opc-ua/i,
  /open62541/i,
  /mqtt/i,
  /bacnet/i,
  /^s7[-_]/i,
  /node-snap7/i,
  /snap7/i,
  /dnp3/i,
  /profibus/i,
  /profinet/i,
  /ethernet-?ip/i,
  /canopen/i,
  /coap/i,
  /node-opcua/i,
  /plc4x/i,
  /hivemq/i,
  /kepware/i,
];

// 允许的白名单依赖（即便命中上面某些宽松关键词，也应放行——目前为空，保留位）。
const DEP_ALLOWLIST = new Set([]);

// ---------------------------------------------------------------------------
// B. 源码 import/require 黑名单：与依赖名黑名单同源 + 常见在线采集客户端类名关键词
// ---------------------------------------------------------------------------
const BANNED_IMPORT_PATTERNS = [
  ...BANNED_DEP_PATTERNS,
  /historian.?client/i,
  /scada.?client/i,
  /dcs.?adapter/i,
  /plc.?adapter/i,
  /lims.?adapter/i,
  /mes.?adapter/i,
  /erp.?adapter/i,
];

// ---------------------------------------------------------------------------
// C. 工业系统专名 + 网络/连接语境关键词共现检测
// ---------------------------------------------------------------------------
const INDUSTRIAL_SYSTEM_NAMES = /\b(DCS|PLC|SCADA|Historian|LIMS|MES|ERP)\b/;
// ⚠「数据接入」是产品里那个页面的名字（Data Onboarding），不是"接入工业系统"。
//   UI 文案里「由『数据接入 → 导入流水线』导入 LIMS 文件产生」说的恰恰是**不连接**——
//   靠导入本地导出文件拿数据。后行断言只排除这一个专名，其余「接入」照旧命中。
const NETWORK_CONTEXT_RE = /(connect|connection|client|adapter|socket|endpoint|subscribe|subscription|poll(?:ing)?|realtime|real-time|写回|回写|订阅|轮询|采集|在线连接|连接到|(?<!数据)接入)/i;
// 否定/声明性上下文：本系统"不接入/不连接/禁止/永久禁止/零残留/不存在" XX ——这是在申明红线，
// 不是在实现连接，必须排除，否则本文件、CLAUDE.md 摘录、测试用例文档字符串会自我误报。
const NEGATION_RE = /(不接入|不连接|不得连接|禁止|永久禁止|零残留|不存在|勿|禁用|不允许|不做|red\s*line|redline|红线)/i;

// 白名单：用户配置大模型 API 与本机 ML 服务相关文件/标识符，即使含"connect/client"等词也放行。
const WHITELIST_FILE_HINTS = [
  /external-model-call-service/i,
  /ml-bridge-service/i,
  /model-providers?/i,
  /ai-routing/i,
];
const WHITELIST_TOKEN_RE = /(127\.0\.0\.1|localhost|17765|model_provider|modelProvider|ml_server|mlServer|大模型|本机\s*ML)/i;

// ---------------------------------------------------------------------------
// 扫描目录
// ---------------------------------------------------------------------------
const SCAN_DIRS = [
  path.join(ROOT, 'src'),
];
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'build', 'out']);
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx']);

function isStrictChild(parentPath, childPath) {
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveExtraScanDir() {
  const requested = process.env.COGNIG_OFFLINE_GUARD_EXTRA_SCAN_DIR;
  if (!requested) return null;

  const resolved = fs.realpathSync(requested);
  const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('COGNIG_OFFLINE_GUARD_EXTRA_SCAN_DIR 必须是真实目录，不能是符号链接或联接。');
  }

  const verifyTemp = process.env.COGNIG_VERIFY_TEMP_DIR;
  const allowedRoot = verifyTemp ? fs.realpathSync(verifyTemp) : fs.realpathSync(os.tmpdir());
  if (!isStrictChild(allowedRoot, resolved)) {
    throw new Error('COGNIG_OFFLINE_GUARD_EXTRA_SCAN_DIR 必须位于本次 verify 隔离目录或系统临时目录内。');
  }
  return resolved;
}

const extraScanDir = resolveExtraScanDir();
if (extraScanDir) SCAN_DIRS.push(extraScanDir);

function walk(dir, onFile) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, onFile);
    } else if (entry.isFile() && SOURCE_EXTS.has(path.extname(entry.name))) {
      onFile(full);
    }
  }
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const violations = [];

function relPath(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

// --- A. package.json 依赖扫描 ---
function scanPackageJson() {
  const pkgPath = path.join(ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const allDeps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {}, pkg.optionalDependencies || {});
  for (const depName of Object.keys(allDeps)) {
    if (DEP_ALLOWLIST.has(depName)) continue;
    for (const pattern of BANNED_DEP_PATTERNS) {
      if (pattern.test(depName)) {
        violations.push({
          file: 'package.json',
          line: 0,
          rule: `依赖黑名单命中：${depName}（匹配 ${pattern}）`,
        });
        break;
      }
    }
  }
}

// --- A'. ml/requirements.txt 扫描 ---
function scanMlRequirements() {
  const reqPath = path.join(ROOT, 'ml', 'requirements.txt');
  if (!fs.existsSync(reqPath)) return;
  const lines = fs.readFileSync(reqPath, 'utf8').split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const pkgName = trimmed.split(/[=~<>! \t]/)[0].replace(/^﻿/, '');
    if (!pkgName) return;
    for (const pattern of BANNED_DEP_PATTERNS) {
      if (pattern.test(pkgName)) {
        violations.push({
          file: 'ml/requirements.txt',
          line: idx + 1,
          rule: `依赖黑名单命中：${pkgName}（匹配 ${pattern}）`,
        });
        break;
      }
    }
  });
}

// --- B/C. 源码扫描 ---
function scanSourceFile(filePath) {
  const rel = relPath(filePath);
  const raw = fs.readFileSync(filePath, 'utf8');
  const src = stripComments(raw);
  const isWhitelistFile = WHITELIST_FILE_HINTS.some(re => re.test(rel));
  const lines = src.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;

    // B. import/require 黑名单
    const importMatch = lineText.match(/(?:require\(\s*['"`]([^'"`]+)['"`]\s*\)|from\s+['"`]([^'"`]+)['"`]|import\s+['"`]([^'"`]+)['"`])/);
    if (importMatch) {
      const moduleName = importMatch[1] || importMatch[2] || importMatch[3];
      // 窄豁免（V6.0 G2）：`src/services/file-adapters/` 内部的**相对**导入。
      // 该目录按构造只做本地文件解析（parseLocalFile 五签名），`lims-adapter` 这类命名
      // 指的是"LIMS 导出**文件**的语义适配器"，不是在线 LIMS 客户端——黑名单本意拦的是后者。
      // 豁免范围刻意收得极窄：①仅相对路径（不放行任何 npm 包名，在线客户端必然来自包）；
      // ②仅本目录；③规则 C（工业专名 × 网络语境）对这些文件内容照常生效，真写了 connect/
      // socket/订阅仍会被拦。**不得据此扩大到其他目录或放行裸包名。**
      const isLocalFileAdapterImport =
        rel.replace(/\\/g, '/').includes('src/services/file-adapters/') && moduleName.startsWith('.');
      for (const pattern of isLocalFileAdapterImport ? [] : BANNED_IMPORT_PATTERNS) {
        if (pattern.test(moduleName)) {
          violations.push({
            file: rel,
            line: lineNo,
            rule: `源码导入黑名单命中："${moduleName}"（匹配 ${pattern}）`,
          });
          break;
        }
      }
    }

    // C. 工业系统专名 + 网络语境共现
    if (INDUSTRIAL_SYSTEM_NAMES.test(lineText) && NETWORK_CONTEXT_RE.test(lineText)) {
      if (NEGATION_RE.test(lineText)) return; // 声明性红线陈述，放行
      if (isWhitelistFile && WHITELIST_TOKEN_RE.test(lineText)) return;
      violations.push({
        file: rel,
        line: lineNo,
        rule: `疑似工业系统在线连接代码："${lineText.trim().slice(0, 120)}"`,
      });
    }
  });
}

scanPackageJson();
scanMlRequirements();
for (const dir of SCAN_DIRS) {
  walk(dir, scanSourceFile);
}

if (violations.length) {
  console.error('[offline-guard] 单机离线守卫命中违规（TC-RUNTIME-004 / TC-SAFE-001）：');
  for (const v of violations) {
    console.error(`  - ${v.file}:${v.line}  ${v.rule}`);
  }
  console.error(`共 ${violations.length} 处。若确认为误报（如新增白名单大模型/本机 ML 调用），`
    + '请更新 scripts/offline-guard.js 的白名单规则，而不是绕过本门。');
  process.exit(1);
}

console.log('[offline-guard] 通过：未发现工业系统网络客户端/在线 Adapter/订阅回写代码（依赖 + src/ 源码扫描）。');
process.exit(0);
