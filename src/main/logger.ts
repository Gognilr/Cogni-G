import fs from 'fs';
import path from 'path';
import { app } from 'electron';

// W3-1：分级结构化日志（info/warn/error/debug）+ 5MB 自动轮转 → userData/logs/app.log
// 开发模式：全级别同时输出到 console；生产模式：仅 warn/error 输出到 console

type Level = 'debug' | 'info' | 'warn' | 'error';

const MAX_SIZE = 5 * 1024 * 1024;
let _stream: fs.WriteStream | null = null;
let _initialized = false;

function getStream(): fs.WriteStream | null {
  if (_initialized) return _stream;
  _initialized = true;
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, 'app.log');
    try { if (fs.statSync(p).size > MAX_SIZE) fs.renameSync(p, p + '.bak'); } catch { }
    _stream = fs.createWriteStream(p, { flags: 'a' });
  } catch { }
  return _stream;
}

const isDev = !app.isPackaged;

function write(level: Level, tag: string, msg: string): void {
  const line = `[${new Date().toISOString()}] [${level.toUpperCase().padEnd(5)}] [${tag}] ${msg}`;
  try { getStream()?.write(line + '\n'); } catch { }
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
