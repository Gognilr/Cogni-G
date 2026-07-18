#!/usr/bin/env node
/**
 * ipc-new-handler-gate.js（P2-1 步骤 A：IPC 增量合规门）
 *
 * 背景：`src/main/ipc-result.ts` 文件头明确定调——「仅新增/改动的 IPC handler 采用
 * IpcResult 格式，存量 handler 保持不变（零回归风险）」。本门**不**要求存量 602 个
 * handler 改造，只冻结当前全部 channel 为基线，此后**新出现**的 channel 必须同时满足：
 *   ① 返回值走 ipcOk / ipcErr（src/main/ipc-result.ts）或 executePolicy（内部即用两者）
 *   ② 入参过 parseIpcInput（src/main/ipc-policy.ts，Zod）或 executePolicy（内部即调用它）
 *   ③ 失败路径带 messageCode——不得手搓一个带 errorCode 却漏 messageCode 的裸对象字面量
 *     绕过 ipcErr 工厂（该工厂的 messageCode 默认等于 errorCode，天然满足；违反方式是
 *     不走工厂、自己拼字面量）
 *
 * 三条规则**全部走 TypeScript AST 判定，不做文本正则**：注释与字符串字面量不进入语法树，
 * 因此 `// TODO 以后改成 ipcOk(...) 并加 parseIpcInput(...)` 这类注释无法骗过门（早期文本
 * 匹配版本确实被这句话绕过拿到假绿，见 checkCompliance 注释）。
 *
 * 与 inline-handler-census.js 同一范式：按基线冻结、只做增量判定，不追溯存量。
 *
 * 用法：
 *   node scripts/ipc-new-handler-gate.js            # 校验（基线外的新 channel 不合规则 exit 1）
 *   node scripts/ipc-new-handler-gate.js --update   # 用当前全部 channel 重写基线（存量冻结用，日常不应再需要）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const IPC_DIR = path.join(ROOT, 'src', 'main', 'ipc');
const BASELINE_PATH = path.join(__dirname, 'ipc-handler-baseline.json');
const UPDATE = process.argv.includes('--update');

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(abs));
    } else if (entry.name.endsWith('.ts')) {
      out.push(abs);
    }
  }
  return out.sort();
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, child => visit(child, callback));
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/** 扫描单个文件，返回该文件内所有 ipcMain.handle('channel', ...) 的 { channel, file, line, callback, sourceFile }。 */
function parseHandlersWithBody(file) {
  const relativePath = rel(file);
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const handlers = [];
  visit(sourceFile, node => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2 || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.expression.getText(sourceFile) !== 'ipcMain' || node.expression.name.text !== 'handle') return;
    const channelNode = node.arguments[0];
    const callback = node.arguments[1];
    if (!channelNode || !ts.isStringLiteralLike(channelNode)) return;
    handlers.push({
      channel: channelNode.text,
      file: relativePath,
      line: lineOf(sourceFile, node),
      callback,
      sourceFile,
    });
  });
  return handlers;
}

/** 取被调用者的函数名：`f()` → 'f'；`obj.f()` → 'f'；其余返回 null。 */
function calleeName(callExpression) {
  const target = callExpression.expression;
  if (ts.isIdentifier(target)) return target.text;
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  return null;
}

/** 取对象字面量的直接属性名集合。展开语法（...x）不计入——新 handler 不该手搓错误对象，从严。 */
function literalPropertyNames(objectLiteral) {
  const names = new Set();
  for (const property of objectLiteral.properties) {
    if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
      const name = property.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) names.add(name.text);
    }
  }
  return names;
}

/**
 * 三条规则的独立判定，全部走 AST（不做文本正则）。
 *
 * 走 AST 而非文本匹配是被真实绕过逼出来的（协调者复核发现）：对 `callback.getText()` 做正则时，
 * 注释与字符串字面量也参与匹配，于是一句
 *   `// TODO 以后改成 ipcOk( ... ) 并加 parseIpcInput( schema, payload )`
 * 就能让规则①②同时假绿——而这恰恰是真人最可能写下的注释措辞。改判 AST 后，注释、字符串、
 * 乃至被整段注释掉的代码都不进入语法树，天然不参与判定。
 *
 * 三条规则互不依赖，每条都能被单独一段变异代码触发（见变异检验记录）。
 */
function checkCompliance(handler) {
  const { callback, sourceFile } = handler;
  const calledFunctions = new Set();
  const bareErrorLiterals = [];

  visit(callback, node => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name) calledFunctions.add(name);
      return;
    }
    // 规则③：失败路径不得绕过 ipcErr 工厂手搓裸对象。ipcErr()/executePolicy() 工厂本身保证
    // messageCode（默认=errorCode），故只判「直接带 errorCode 属性却无 messageCode 属性」的
    // 对象字面量。注意 `{ ...ipcErr('X','y'), extra: 1 }` 的 errorCode 来自展开、不是直接属性，
    // 不会被误判。
    if (ts.isObjectLiteralExpression(node)) {
      const names = literalPropertyNames(node);
      if (names.has('errorCode') && !names.has('messageCode')) {
        bareErrorLiterals.push(node.getText(sourceFile).replace(/\s+/g, ' '));
      }
    }
  });

  // 规则①：返回值必须经 ipcOk/ipcErr/executePolicy 构造（三者是唯一合规的返回值构造入口）。
  const ruleResult = calledFunctions.has('ipcOk') || calledFunctions.has('ipcErr') || calledFunctions.has('executePolicy');

  // 规则②：入参必须经 parseIpcInput 校验，或走内部已调用它的 executePolicy。
  const ruleSchema = calledFunctions.has('parseIpcInput') || calledFunctions.has('executePolicy');

  const ruleMessageCode = bareErrorLiterals.length === 0;

  return { ruleResult, ruleSchema, ruleMessageCode, bareErrorLiterals };
}

const allHandlers = listFiles(IPC_DIR).flatMap(parseHandlersWithBody);
const currentChannels = Array.from(new Set(allHandlers.map(h => h.channel))).sort();

if (UPDATE) {
  fs.writeFileSync(BASELINE_PATH, JSON.stringify({
    description: 'P2-1 步骤A：IPC handler channel 冻结基线。基线内 channel 存量豁免（零回归承诺），' +
      '此后新出现的 channel 必须满足 ipc-new-handler-gate.js 的三条合规规则。用 --update 重写（日常不应再需要，' +
      '除非确认新增 channel 已合规并想收窄基线范围）。',
    generatedAt: new Date().toISOString(),
    count: currentChannels.length,
    channels: currentChannels,
  }, null, 2) + '\n', 'utf8');
  console.log(`[ipc-new-handler-gate] 基线已更新：${currentChannels.length} 个 channel`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
} catch (e) {
  console.error(`✗ 无法读取基线 ${BASELINE_PATH}: ${e.message}；首次请运行 --update 生成`);
  process.exit(1);
}
const baselineSet = new Set(baseline.channels || []);

const newHandlers = allHandlers.filter(h => !baselineSet.has(h.channel));
const violations = [];
const offendingChannels = new Set();
for (const handler of newHandlers) {
  const { ruleResult, ruleSchema, ruleMessageCode, bareErrorLiterals } = checkCompliance(handler);
  const where = `${handler.channel} (${handler.file}:${handler.line})`;
  if (!ruleResult) violations.push(`  · ${where}: 未使用 ipcOk/ipcErr/executePolicy 构造返回值（规则①）`);
  if (!ruleSchema) violations.push(`  · ${where}: 入参未经 parseIpcInput 或 executePolicy 校验（规则②）`);
  if (!ruleMessageCode) violations.push(`  · ${where}: 失败路径手搓了带 errorCode 却缺 messageCode 的裸对象：${bareErrorLiterals.join(' | ')}（规则③）`);
  if (!ruleResult || !ruleSchema || !ruleMessageCode) offendingChannels.add(handler.channel);
}

if (violations.length > 0) {
  console.error(`✗ 发现 ${newHandlers.length} 个基线外新 channel，其中 ${offendingChannels.size} 个不合规（共 ${violations.length} 条违规）：`);
  console.error(violations.join('\n'));
  console.error('  新增 IPC handler 必须：①经 ipcOk/ipcErr（或 executePolicy）返回 ②入参经 parseIpcInput（或 executePolicy）校验 ③失败路径不得绕过 ipcErr 工厂手搓缺 messageCode 的对象。');
  console.error('  参考现成写法：src/main/ipc/model-registry.ts（ipcOk/ipcErr 直用）或 src/main/ipc/doe.ts（executePolicy）。');
  process.exit(1);
}

if (newHandlers.length > 0) {
  console.log(`  ℹ 发现 ${newHandlers.length} 个基线外新 channel，均合规。建议随手运行 --update 收窄基线（非必须，存量豁免不受影响）。`);
}
console.log(`✓ ipc-new-handler-gate 通过：${currentChannels.length} 个 channel（基线 ${baselineSet.size} 个 + 新增 ${newHandlers.length} 个均合规）`);
process.exit(0);
