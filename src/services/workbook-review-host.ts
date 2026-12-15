import * as path from 'path';
import * as os from 'os';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcessByStdio } from 'child_process';
import type { Readable, Writable } from 'stream';
import type { WorkerReply } from './safe-xlsx-ingestion-service';
import { REVIEW_BUDGET, MAX_REVIEW_OUTPUT } from './workbook-review-limits';
import { readReviewPolicy, WORKBOOK_RELEASE_PIN, WORKBOOK_RUNTIME_DIR, unavailable,
  verifyReviewFiles, type ReviewPolicy } from './workbook-review-release';

export interface ReviewRequest {
  readonly review: 'sheets' | 'detail';
  readonly sheet?: number;
  readonly signal: AbortSignal;
  check(): void;
  load(): { buffer: Buffer; sha256: string };
}
export interface ReviewHost {
  ready(): void;
  parse(request: ReviewRequest): Promise<WorkerReply>;
}

interface Release { dir: string; policy: ReviewPolicy }
function installedRelease(): Release {
  try {
    if (process.platform !== 'win32' || process.arch !== 'x64' || !WORKBOOK_RELEASE_PIN) throw unavailable();
    const { app } = require('electron') as typeof import('electron');
    if (!app?.isPackaged || !process.resourcesPath) throw unavailable();
    const dir = path.join(process.resourcesPath, WORKBOOK_RUNTIME_DIR);
    const policy = readReviewPolicy(dir, app.getVersion(), WORKBOOK_RELEASE_PIN);
    const build = /^10\.0\.(\d+)(?:\.|$)/.exec(os.release());
    if (!build || parseInt(build[1], 10) < policy.minWindowsBuild ||
        os.totalmem() < policy.minPhysicalBytes) throw unavailable();
    return { dir, policy };
  } catch { throw unavailable(); } // Do not leak installation paths or trust errors into IPC.
}

type Child = ChildProcessByStdio<Writable, Readable, null>;
function launch(release: Release, nonce: string): Child {
  const { dir, policy } = release;
  return spawn(path.join(dir, 'review-job.exe'),
    [String(process.pid), String(policy.jobCommitBytes), String(REVIEW_BUDGET.timeoutMs), nonce], {
      cwd: dir, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
    });
}

function parseReceipt(bytes: Buffer, request: ReviewRequest, nonce: string, pid: string,
                      policy: ReviewPolicy, sha256: string): WorkerReply {
  // Three separate facts: host confirmed before dispatch; parser consumed these exact bytes;
  // host independently observed exit 0, no surviving process, and the approved commit ceiling.
  const lines = bytes.toString('utf8').split('\n');
  if (lines.length !== 3 || lines[2] !== '' ||
      lines[1] !== ['DONE', nonce, pid, String(policy.jobCommitBytes)].join(' ')) throw unavailable();
  const value = JSON.parse(lines[0]);
  if (value?.nonce !== nonce || value.sha256 !== sha256 || value.review !== request.review ||
      value.sheet !== (request.sheet ?? null) || value.protocol !== policy.protocol) throw unavailable();
  if (value.ok === false) {
    const allowed = ['REVIEW_RANGE','REVIEW_SIZE','REVIEW_VISIBILITY','REVIEW_UNVERIFIED_CELL',
      'REVIEW_FORMAT','REVIEW_DATE','REVIEW_SHEETS'];
    return { ok: false, errorCode: allowed.includes(value.errorCode) ? value.errorCode : 'REVIEW_READ_FAILED',
      message: '工作簿未能通过完整性核对' };
  }
  const names = value.sheetNames, indexes = value.reviewSheetIndexes;
  if (value.ok !== true || !Array.isArray(value.sheets) || !Array.isArray(names) ||
      !Array.isArray(indexes) || !names.length || names.length > 256 ||
      new Set(names).size !== names.length || names.length !== indexes.length ||
      names.some(n => typeof n !== 'string' || !n.trim() || n.length > 256) ||
      indexes.some((n, i) => !Number.isSafeInteger(n) || n < 0 || n > 255 || (i && n <= indexes[i - 1]))) throw unavailable();
  if (request.review === 'sheets') {
    if (value.sheets.length) throw unavailable();
  } else {
    const s = value.sheets[0], at = indexes.indexOf(request.sheet);
    if (at < 0 || value.sheets.length !== 1 || !s || s.name !== names[at] || s.truncated !== false ||
        !Array.isArray(s.rows) || s.rows.length < 2 || !Array.isArray(s.rowNumbers) ||
        !Number.isSafeInteger(s.totalRowsHint) || s.totalRowsHint < s.rows.length ||
        s.totalRowsHint > REVIEW_BUDGET.maxRows || !Number.isSafeInteger(s.totalColumnsHint) ||
        s.totalColumnsHint < 1 || s.totalColumnsHint > REVIEW_BUDGET.maxColumns ||
        s.totalRowsHint * s.totalColumnsHint > REVIEW_BUDGET.maxCells ||
        !Number.isSafeInteger(s.review?.firstColumn) || s.review.firstColumn < 0 ||
        s.review.firstColumn + s.totalColumnsHint > 16384 ||
        !Array.isArray(s.review.percentCells) || s.review.percentCells.length > REVIEW_BUDGET.maxCells ||
        s.review.percentCells.some((v: unknown) => typeof v !== 'string' || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(v)) ||
        s.rows.some((row: unknown) => !Array.isArray(row) || row.length !== s.totalColumnsHint) ||
        s.rowNumbers.some((n: number) => !Number.isSafeInteger(n) || n < 1 || n > 1048576)) throw unavailable();
    // Return only the review surface. The common ingestion port still validates every cell and row.
    return { ok: true, sheetNames: names, reviewSheetIndexes: indexes, sheets: [{
      name: s.name, rows: s.rows, rowNumbers: s.rowNumbers, totalRowsHint: s.totalRowsHint,
      totalColumnsHint: s.totalColumnsHint, truncated: false,
      review: { firstColumn: s.review.firstColumn, percentCells: s.review.percentCells },
    }] };
  }
  return { ok: true, sheetNames: names, reviewSheetIndexes: indexes, sheets: [] };
}

/** A one-shot authenticated launch. Explicit dependencies permit a synthetic transport in isolated tests only. */
export function runReviewJob(request: ReviewRequest, release: Release, start = launch,
                             verifyFiles = verifyReviewFiles): Promise<WorkerReply> {
  const nonce = randomBytes(24).toString('hex');
  const { dir, policy } = release;
  const controller = new AbortController();
  const until = performance.now() + REVIEW_BUDGET.timeoutMs;
  return new Promise((resolve, reject) => {
    let child: Child | undefined;
    let settled = false, pid = '', digest = '', count = 0;
    const chunks: Buffer[] = [];
    const finish = (reply?: WorkerReply, cause?: unknown): void => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', cancel);
      controller.abort();
      chunks.length = 0;
      if (reply) { resolve(reply); return; }
      // The host alone owns the non-inheritable job handle. Ending it also closes its job.
      if (child && child.exitCode === null && !child.killed) {
        try { child.kill(); } catch { /* Host also watches the parent and its own fixed deadline. */ }
      }
      reject(cause || unavailable());
    };
    const cancel = () => finish(undefined, Object.assign(new Error('核对已取消'), { errorCode: 'REVIEW_CANCELLED' }));
    const live = (): boolean => {
      if (settled) return false;
      if (request.signal.aborted) { cancel(); return false; }
      if (performance.now() >= until || !(Date.parse(policy.expiresAt) > Date.now())) { finish(); return false; }
      try { request.check(); return !settled; }
      catch (err) { finish(undefined, err); return false; }
    };
    const watch = setInterval(live, 250);
    const timeout = setTimeout(() => finish(), REVIEW_BUDGET.timeoutMs);
    request.signal.addEventListener('abort', cancel, { once: true });
    if (!live()) return;
    void verifyFiles(dir, policy, controller.signal).then(() => {
      if (!live()) return;
      const processHost = start(release, nonce);
      child = processHost;
      const fail = () => finish();
      processHost.once('error', fail);
      processHost.stdin.on('error', fail);
      processHost.stdout.on('error', fail);
      let line = '';
      processHost.stdout.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (pid) {
          count += chunk.length;
          if (count > MAX_REVIEW_OUTPUT) { finish(); return; }
          chunks.push(chunk);
          return;
        }
        if (line.length + chunk.length > 256) { finish(); return; }
        line += chunk.toString('latin1');
        if (!line.includes('\n')) return;
        const ready = /^READY ([a-f0-9]{48}) ([1-9]\d{0,9}) ([1-9]\d+)\n$/.exec(line);
        if (!ready || ready[0] !== line || ready[1] !== nonce || ready[3] !== String(policy.jobCommitBytes)) {
          finish(); return;
        }
        pid = ready[2];
        if (!live()) return;
        try {
          // No file access before the host proves assignment and limit readback.
          const file = request.load();
          if (!live()) return;
          digest = file.sha256;
          const header = JSON.stringify({ nonce, protocol: policy.protocol, sha256: digest, review: request.review,
            sheet: request.sheet ?? null, length: file.buffer.length });
          processHost.stdin.write(header + '\n');
          processHost.stdin.end(file.buffer);
        } catch { finish(undefined, Object.assign(new Error('工作簿无法读取'), { errorCode: 'REVIEW_READ_FAILED' })); }
      });
      processHost.once('close', (code, signal) => {
        if (!live()) return;
        if (code !== 0 || signal || !pid || !digest) { finish(); return; }
        try {
          const reply = parseReceipt(Buffer.concat(chunks, count), request, nonce, pid, policy, digest);
          if (live()) finish(reply);
        } catch { finish(); }
      });
    }).catch(() => finish());
  });
}

export const installedReviewHost: ReviewHost = {
  ready: () => { installedRelease(); },
  parse: request => runReviewJob(request, installedRelease()),
};
