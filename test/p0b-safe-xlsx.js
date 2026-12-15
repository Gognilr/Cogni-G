'use strict';

/* P0-B：不可信 XLSX 统一摄入、ZIP/工作表预算、Worker 回收与供应链门。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const AdmZip = require('adm-zip');

const root = path.resolve(__dirname, '..');
const requireWindowsReparseFixture = process.env.COGNIG_REQUIRE_WINDOWS_REPARSE_FIXTURE === '1';
const {
  safeXlsxIngestionService,
  xlsxRowsToRecords,
} = require(path.join(root, 'dist', 'services', 'safe-xlsx-ingestion-service'));

async function expectCode(run, code) {
  let caught;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应拒绝并返回 ${code}`);
  assert.strictEqual(caught.errorCode, code, `错误码应稳定为 ${code}，实际 ${caught.errorCode}`);
}

function writeWorkbook(file, rows, ref) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  if (ref) ws['!ref'] = ref;
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  XLSX.writeFile(wb, file, { compression: true });
}

function minimalZip(extra) {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
  ));
  zip.addFile('xl/workbook.xml', Buffer.from(
    '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"></workbook>',
  ));
  if (extra) extra(zip);
  return zip.toBuffer();
}

function writeFixture(dir, name, buffer) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, buffer);
  return file;
}

function patchCentralUncompressedSize(buffer, entryName, size) {
  const out = Buffer.from(buffer);
  let offset = 0;
  while (offset + 46 <= out.length) {
    const sig = out.readUInt32LE(offset);
    if (sig !== 0x02014b50) {
      offset++;
      continue;
    }
    const nameLen = out.readUInt16LE(offset + 28);
    const extraLen = out.readUInt16LE(offset + 30);
    const commentLen = out.readUInt16LE(offset + 32);
    const name = out.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (name === entryName) {
      out.writeUInt32LE(size >>> 0, offset + 24);
      return out;
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`未找到 ZIP 中央目录条目：${entryName}`);
}

function replaceZipEntryName(buffer, from, to) {
  assert.strictEqual(Buffer.byteLength(from), Buffer.byteLength(to), 'ZIP 名称替换必须等长');
  const out = Buffer.from(buffer);
  const needle = Buffer.from(from);
  const replacement = Buffer.from(to);
  let offset = 0;
  let count = 0;
  while ((offset = out.indexOf(needle, offset)) >= 0) {
    replacement.copy(out, offset);
    offset += replacement.length;
    count++;
  }
  assert(count >= 2, '应同时替换 ZIP 本地头与中央目录名称');
  return out;
}

class ReparseGateBlockedError extends Error {
  constructor(reasons) {
    super(`P0-B Windows reparse dynamic gate BLOCKED: ${reasons.join('; ')}`);
    this.name = 'ReparseGateBlockedError';
    this.reasons = reasons;
  }
}

function isReparseCreationDenied(error) {
  return ['EPERM', 'EACCES', 'UNKNOWN', 'EINVAL', 'ENOTSUP'].includes(error && error.code);
}

async function runReparseFixture(label, createFixture, verifyFixture, state) {
  try {
    createFixture();
  } catch (error) {
    if (!isReparseCreationDenied(error)) throw error;
    const reason = `${label}: ${error.code || 'UNKNOWN'} ${error.message || ''}`.trim();
    state.blocked.push(reason);
    console.log(`P0-B REPARSE_FIXTURE status=BLOCKED decision=NO-GO fixture=${label} reason=${JSON.stringify(reason)}`);
    return false;
  }

  // Creation and verification are deliberately separated. A permission error
  // from the service under test must not be misclassified as runner incapability.
  await verifyFixture();
  state.executed.push(label);
  console.log(`P0-B REPARSE_FIXTURE status=PASS fixture=${label}`);
  return true;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p0b-xlsx-'));
  const reparseState = { executed: [], blocked: [] };
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.dependencies.xlsx, 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz');
    assert.strictEqual(pkg.dependencies['adm-zip'], '0.6.1');
    assert.strictEqual(pkg.dependencies.uuid, '11.1.1');
    assert(!pkg.dependencies.exceljs, '不得保留会新增生产 high 的 ExcelJS 试验依赖');
    const lockText = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    assert(!lockText.includes('xlsx-0.18.5'), 'lockfile 不得残留旧 SheetJS 0.18.5');

    for (const rel of [
      'src/services/file-adapters/excel-adapter.ts',
      'src/main/ipc/rule.ts',
      'src/main/ipc/system.ts',
    ]) {
      const source = fs.readFileSync(path.join(root, rel), 'utf8');
      assert(!/XLSX\.(?:readFile|read)\s*\(/.test(source), `${rel} 不得绕过统一摄入端口`);
      assert(source.includes('safeXlsxIngestionService'), `${rel} 必须调用统一安全摄入端口`);
    }
    const workerSource = fs.readFileSync(path.join(root, 'src/services/xlsx-parse-worker.ts'), 'utf8');
    assert(workerSource.includes('XLSX.read('), '仅受限 Worker 允许触达解析库');

    const normal = path.join(dir, 'normal.xlsx');
    writeWorkbook(normal, [
      ['id', '名称', '数值'],
      [1, '温度', 123.5],
      [2, '压力', 6.2],
    ]);
    const parsed = await safeXlsxIngestionService.parseFile(normal, {
      maxRows: 100,
      maxColumns: 16,
      maxCells: 1_000,
    });
    assert.strictEqual(parsed.fileName, 'normal.xlsx');
    assert.strictEqual(parsed.sha256, crypto.createHash('sha256').update(fs.readFileSync(normal)).digest('hex'));
    assert.strictEqual(parsed.sheets.length, 1);
    assert.deepStrictEqual(
      xlsxRowsToRecords(parsed.sheets[0].rows).map(row => ({ id: row.id, name: row['名称'], value: row['数值'] })),
      [{ id: 1, name: '温度', value: 123.5 }, { id: 2, name: '压力', value: 6.2 }],
    );
    const protoRows = [['__proto__', 'constructor', 'ok'], ['polluted', 'bad', 'yes']];
    const protoRecord = xlsxRowsToRecords(protoRows)[0];
    assert.strictEqual(Object.getPrototypeOf(protoRecord), null, '表头记录必须是无原型对象');
    assert.strictEqual({}.polluted, undefined, '特殊表头不得污染对象原型');

    const legacy = path.join(dir, 'legacy.xls');
    fs.copyFileSync(normal, legacy);
    await expectCode(() => safeXlsxIngestionService.parseFile(legacy), 'XLSX_EXTENSION_FORBIDDEN');
    await expectCode(
      () => safeXlsxIngestionService.parseFile('\\\\fileserver\\share\\evil.xlsx'),
      'XLSX_NETWORK_PATH_FORBIDDEN',
    );

    const oversized = path.join(dir, 'oversized.xlsx');
    const fd = fs.openSync(oversized, 'w');
    fs.ftruncateSync(fd, 25 * 1024 * 1024 + 1);
    fs.closeSync(fd);
    await expectCode(() => safeXlsxIngestionService.parseFile(oversized), 'XLSX_FILE_TOO_LARGE');

    const symlink = path.join(dir, 'link.xlsx');
    await runReparseFixture(
      'file-symlink',
      () => fs.symlinkSync(normal, symlink, 'file'),
      () => expectCode(() => safeXlsxIngestionService.parseFile(symlink), 'XLSX_SYMLINK_FORBIDDEN'),
      reparseState,
    );

    // A directory junction/reparse component must be rejected as well, rather
    // than only checking the final filename.
    const junction = path.join(dir, 'junction-root');
    await runReparseFixture(
      'directory-junction',
      () => fs.symlinkSync(dir, junction, 'junction'),
      () => expectCode(
        () => safeXlsxIngestionService.parseFile(path.join(junction, 'normal.xlsx')),
        'XLSX_SYMLINK_FORBIDDEN',
      ),
      reparseState,
    );

    if (requireWindowsReparseFixture) {
      const reasons = [];
      if (process.platform !== 'win32') reasons.push(`runner platform is ${process.platform}, Windows is required`);
      if (!reparseState.executed.includes('directory-junction')) {
        reasons.push('controlled Windows directory-junction fixture did not execute');
      }
      if (reasons.length > 0) throw new ReparseGateBlockedError([...reasons, ...reparseState.blocked]);
      console.log(`P0-B WINDOWS_REPARSE_GATE status=GO executed=${reparseState.executed.join(',')}`);
    }

    // Deterministically replace the path immediately after open(). The service
    // must compare final-path identity with the held FD and reject the swap.
    const raced = path.join(dir, 'race.xlsx');
    const replacement = path.join(dir, 'replacement.xlsx');
    const moved = path.join(dir, 'race-opened.xlsx');
    fs.copyFileSync(normal, raced);
    fs.copyFileSync(normal, replacement);
    const originalOpenSync = fs.openSync;
    let replacedAfterOpen = false;
    // 观测到的 openSync 调用（路径 + 是否命中夹具判据），仅用于失败时定位。
    const observedOpens = [];
    let swapError = null;
    fs.openSync = function patchedOpenSync(file, flags, mode) {
      const opened = mode === undefined
        ? originalOpenSync.call(fs, file, flags)
        : originalOpenSync.call(fs, file, flags, mode);
      const resolvedArg = path.resolve(String(file));
      observedOpens.push({ path: resolvedArg, matched: resolvedArg === raced });
      if (!replacedAfterOpen && resolvedArg === raced) {
        replacedAfterOpen = true;
        try {
          fs.renameSync(raced, moved);
          fs.renameSync(replacement, raced);
        } catch (error) {
          swapError = error;   // 记录后原样抛出，不改变原有行为
          throw error;
        }
      }
      return opened;
    };
    let raceError;
    try {
      try {
        await safeXlsxIngestionService.parseFile(raced);
      } catch (error) {
        raceError = error;
      }
    } finally {
      fs.openSync = originalOpenSync;
    }
    // 断言强度不变，只是把「没抛错」和「抛了别的错」这两种失败的现场一起带出来：
    // 光看「应拒绝并返回 XLSX_FILE_CHANGED」无法区分「夹具没换成」与「换了但没检出」，
    // 而这两者的根因完全不同。
    const raceDiagnostics = () => {
      const inodeOf = (target) => {
        try { return String(fs.statSync(target).ino); } catch { return null; }
      };
      return JSON.stringify({
        replacedAfterOpen,
        swapError: swapError ? `${swapError.code || ''} ${swapError.message}`.trim() : null,
        observedOpens,
        racedIno: inodeOf(raced),
        movedIno: inodeOf(moved),
        replacementIno: inodeOf(replacement),
      });
    };
    assert(raceError, `应拒绝并返回 XLSX_FILE_CHANGED；夹具现场 ${raceDiagnostics()}`);
    assert.strictEqual(raceError.errorCode, 'XLSX_FILE_CHANGED',
      `错误码应稳定为 XLSX_FILE_CHANGED，实际 ${raceError.errorCode}；夹具现场 ${raceDiagnostics()}`);
    assert(replacedAfterOpen, '竞争替换夹具必须在同一 open 调用后执行');

    // ── 换文件检测必须用精确（bigint）身份，不能用 Number 形态的 ino ──
    // 上面那条竞争夹具能否抓到换文件，此前**取决于运气**：Windows 的 NTFS File ID 是
    // `(序列号 << 48) | MFT 记录号`，实测量级 ~9.5e15 已超过 Number.MAX_SAFE_INTEGER，
    // 转 double 后 ulp = 2，而先后创建的两个文件记录号常常只差 1 → 两个不同文件的
    // Number 形态 ino 完全相等。实测 400 组并存文件对里 18 组（4.5%）如此，完整 verify
    // 里也真的漏过一次（parseFile 根本没抛错），而单跑 30 轮复现不了。
    // 这条夹具把那个 4.5% 变成 100%：直接喂一对「真实值差 1、Number 形态相等」的 ino。
    const LOW_INO = 9570149209539972n;
    const HIGH_INO = 9570149209539973n;
    assert.notStrictEqual(LOW_INO, HIGH_INO, '夹具前提：两个 ino 必须是不同的文件');
    assert.strictEqual(Number(LOW_INO), Number(HIGH_INO),
      '夹具前提：这对 ino 在 Number 形态下必须相等，否则这条反例逼不出精度问题');

    const collision = path.join(dir, 'ino-collision.xlsx');
    fs.copyFileSync(normal, collision);
    // 只改 ino，其余（size / mode / isFile）沿用真实 stat，避免顺带放宽别的判定。
    const withIno = (stat, ino) => Object.create(stat, { ino: { value: ino, enumerable: true } });
    const baseStatSync = fs.statSync;
    const baseFstatSync = fs.fstatSync;
    fs.statSync = function collidingStatSync(target, opts) {
      const real = opts === undefined ? baseStatSync.call(fs, target) : baseStatSync.call(fs, target, opts);
      if (path.basename(String(target)).toLowerCase() !== 'ino-collision.xlsx') return real;
      return withIno(real, opts && opts.bigint ? HIGH_INO : Number(HIGH_INO));
    };
    fs.fstatSync = function collidingFstatSync(fd, opts) {
      const real = opts === undefined ? baseFstatSync.call(fs, fd) : baseFstatSync.call(fs, fd, opts);
      return withIno(real, opts && opts.bigint ? LOW_INO : Number(LOW_INO));
    };
    try {
      await expectCode(() => safeXlsxIngestionService.parseFile(collision), 'XLSX_FILE_CHANGED');
    } finally {
      fs.statSync = baseStatSync;
      fs.fstatSync = baseFstatSync;
    }

    // Capture every bounded main-process read and ensure it uses the FD that
    // was opened for the selected file, not a second path-based open.
    const originalReadSync = fs.readSync;
    let selectedFd = null;
    const readFds = [];
    fs.openSync = function trackedOpenSync(file, flags, mode) {
      const opened = mode === undefined
        ? originalOpenSync.call(fs, file, flags)
        : originalOpenSync.call(fs, file, flags, mode);
      if (path.resolve(String(file)) === normal) selectedFd = opened;
      return opened;
    };
    fs.readSync = function trackedReadSync(fd, ...args) {
      if (fd === selectedFd) readFds.push(fd);
      return originalReadSync.call(fs, fd, ...args);
    };
    try {
      await safeXlsxIngestionService.parseFile(normal);
    } finally {
      fs.openSync = originalOpenSync;
      fs.readSync = originalReadSync;
    }
    assert(selectedFd !== null && readFds.length >= 2, '应通过已验证的同一 FD 完成有界读取与探测');
    assert(readFds.every(fd => fd === selectedFd), '不得在路径校验后用另一个 FD 读取文件');

    const slipRaw = minimalZip(zip => zip.addFile('xx/evil.xml', Buffer.from('x')));
    const slip = writeFixture(dir, 'zip-slip.xlsx', replaceZipEntryName(slipRaw, 'xx/evil.xml', '../evil.xml'));
    await expectCode(() => safeXlsxIngestionService.parseFile(slip), 'XLSX_ZIP_SLIP');

    const duplicate = writeFixture(dir, 'duplicate.xlsx', minimalZip(zip => {
      zip.addFile('[content_types].xml', Buffer.from('<Types/>'));
    }));
    await expectCode(() => safeXlsxIngestionService.parseFile(duplicate), 'XLSX_DUPLICATE_ENTRY');

    const ratio = writeFixture(dir, 'ratio.xlsx', minimalZip(zip => {
      zip.addFile('xl/zeros.bin', Buffer.alloc(2 * 1024 * 1024));
    }));
    await expectCode(() => safeXlsxIngestionService.parseFile(ratio), 'XLSX_COMPRESSION_RATIO_EXCEEDED');

    const header4gbRaw = minimalZip(zip => zip.addFile('xl/bomb.bin', Buffer.from('x')));
    const header4gb = writeFixture(
      dir,
      '4gb-header.xlsx',
      patchCentralUncompressedSize(header4gbRaw, 'xl/bomb.bin', 0xffffffff),
    );
    await expectCode(() => safeXlsxIngestionService.parseFile(header4gb), 'XLSX_ENTRY_TOO_LARGE');

    const tooMany = writeFixture(dir, 'too-many-entries.xlsx', minimalZip(zip => {
      for (let i = 0; i < 2_000; i++) zip.addFile(`xl/e/${i}.xml`, Buffer.alloc(0));
    }));
    await expectCode(() => safeXlsxIngestionService.parseFile(tooMany), 'XLSX_ENTRY_COUNT_EXCEEDED');

    const hugeRows = path.join(dir, '500k-rows.xlsx');
    writeWorkbook(hugeRows, [['id'], [1]], 'A1:A500002');
    await expectCode(
      () => safeXlsxIngestionService.parseFile(hugeRows, { maxRows: 1_000, maxCells: 1_000_000 }),
      'XLSX_ROW_BUDGET_EXCEEDED',
    );

    const tooWide = path.join(dir, 'too-wide.xlsx');
    writeWorkbook(tooWide, [['id']], 'A1:ZZ1');
    await expectCode(
      () => safeXlsxIngestionService.parseFile(tooWide, { maxColumns: 64 }),
      'XLSX_COLUMN_BUDGET_EXCEEDED',
    );

    const longString = path.join(dir, 'long-string.xlsx');
    writeWorkbook(longString, [['text'], ['x'.repeat(5_000)]]);
    await expectCode(
      () => safeXlsxIngestionService.parseFile(longString, { maxCellChars: 100 }),
      'XLSX_CELL_STRING_TOO_LARGE',
    );

    await expectCode(
      () => safeXlsxIngestionService.parseFile(normal, { timeoutMs: 1 }),
      'XLSX_PARSE_TIMEOUT',
    );
    const afterTimeout = await safeXlsxIngestionService.parseFile(normal);
    assert.strictEqual(afterTimeout.sheets[0].rows.length, 3, '超时 Worker 回收后下一次正常解析仍应成功');

    console.log('P0-B safe XLSX ingestion tests passed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = error instanceof ReparseGateBlockedError ? 2 : 1;
});
