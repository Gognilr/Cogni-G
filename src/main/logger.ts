import fs from 'fs';
import path from 'path';
import { app } from 'electron';

// W3-1：分级结构化日志（info/warn/error/debug）+ 5MB 自动轮转 → userData/logs/app.log
// 开发模式：全级别同时输出到 console；生产模式：仅 warn/error 输出到 console

type Level = 'debug' | 'info' | 'warn' | 'error';

const MAX_SIZE = 5 * 1024 * 1024;
let _stream: fs.WriteStream | null = null;

function getLogFile(): string {
  return path.join(app.getPath('userData'), 'logs', 'app.log');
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
  if (_stream) return _stream;
  try {
    ensureLogFile(logFile);
    try { if (fs.statSync(logFile).size > MAX_SIZE) fs.renameSync(logFile, logFile + '.bak'); } catch { }
    ensureLogFile(logFile);
    const stream = fs.createWriteStream(logFile, { flags: 'a' });
    // createWriteStream 的 open/error 是异步事件；必须消费错误，下一次日志会重建流。
    stream.on('error', () => { if (_stream === stream) _stream = null; });
    _stream = stream;
  } catch { }
  return _stream;
}

const isDev = !app.isPackaged;

function write(level: Level, tag: string, msg: string): void {
  const line = `[${new Date().toISOString()}] [${level.toUpperCase().padEnd(5)}] [${tag}] ${msg}`;
  try {
    const logFile = getLogFile();
    // 不可只依赖首次初始化：Temp/userData 被外部清理后仍须可恢复写入。
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    getStream(logFile)?.write(line + '\n');
  } catch { }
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
