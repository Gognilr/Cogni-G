import fs from 'fs';
import path from 'path';
import { app } from 'electron';

// W3-1：分级结构化日志（info/warn/error/debug）+ 5MB 自动轮转 → userData/logs/app.log
// 开发模式：全级别同时输出到 console；生产模式：仅 warn/error 输出到 console

type Level = 'debug' | 'info' | 'warn' | 'error';

const MAX_SIZE = 5 * 1024 * 1024;
const streams = new Map<string, fs.WriteStream>();
let suspended = false;
let logDataDir: string | undefined;
const pendingLines: Array<{ file: string; line: string }> = [];
const MAX_PENDING_LINES = 200;

function getLogFile(file = 'app.log'): string {
  return path.join(logDataDir ?? app.getPath('userData'), 'logs', file);
}

/**
 * 日志文件绝对路径。启动失败弹窗要把它原样显示给现场——本模块把写日志的异常整个吞掉，
 * 「日志里没有」从来不等于「没写」，所以必须让人能照着路径去看那个文件到底在不在。
 */
export function getLogFilePath(): string {
  return getLogFile();
}

// 日志目录可能被临时目录清理器删除；每次写入前均重建，并同步 touch 文件，
// 避免 createWriteStream 的异步 open 与目录清理发生竞态后抛出 ENOENT。
function ensureLogFile(logFile: string): void {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, 'a');
  fs.closeSync(fd);
}

function getStream(logFile: string): fs.WriteStream | null {
  const existing = streams.get(logFile);
  if (existing) return existing;
  try {
    ensureLogFile(logFile);
    try { if (fs.statSync(logFile).size > MAX_SIZE) fs.renameSync(logFile, logFile + '.bak'); } catch { /* 轮转失败不阻断日志写入 */ }
    ensureLogFile(logFile);
    const stream = fs.createWriteStream(logFile, { flags: 'a' });
    // createWriteStream 的 open/error 是异步事件；必须消费错误，下一次日志会重建流。
    stream.on('error', () => { if (streams.get(logFile) === stream) streams.delete(logFile); });
    streams.set(logFile, stream);
    return stream;
  } catch { /* 日志流初始化失败时降级返回 null，不影响主流程 */ }
  return null;
}

const isDev = !app.isPackaged;

/** 迁盘时先阻止新日志重开文件，再等待旧文件句柄真正关闭。 */
export async function closeLogStream(): Promise<void> {
  suspended = true;
  const closing = [...streams.values()].map((stream) => {
    if (stream.closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      stream.once('close', resolve);
      stream.end();
    });
  });
  streams.clear();
  await Promise.all(closing);
}

export function resumeLogStream(dataDir?: string): void {
  logDataDir = dataDir;
  suspended = false;
  for (const { file, line } of pendingLines.splice(0)) appendLine(file, line);
}

function appendLine(file: string, line: string): void {
  if (suspended) {
    if (pendingLines.length === MAX_PENDING_LINES) pendingLines.shift();
    pendingLines.push({ file, line });
    return;
  }
  try {
    const logFile = getLogFile(file);
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    getStream(logFile)?.write(line + '\n');
  } catch { /* 日志写入失败不阻断业务 */ }
}

export function appendMlLog(line: string): void {
  appendLine('ml.log', `[${new Date().toISOString()}] ${line}`);
}

function write(level: Level, tag: string, msg: string): void {
  const line = `[${new Date().toISOString()}] [${level.toUpperCase().padEnd(5)}] [${tag}] ${msg}`;
  appendLine('app.log', line);
  if (isDev || level === 'warn' || level === 'error') {
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
  }
}

export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export function makeLogger(tag: string): Logger {
  return {
    debug: (msg) => write('debug', tag, msg),
    info:  (msg) => write('info',  tag, msg),
    warn:  (msg) => write('warn',  tag, msg),
    error: (msg) => write('error', tag, msg),
  };
}
