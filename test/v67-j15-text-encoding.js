'use strict';

/*
 * V6.7 J15 · 文本编码嗅探门（TC67-J15-TEXT-ENCODING）
 *
 * ── 为什么这条是"现场必踩" ───────────────────────────────────────────────
 * 本产品定死的导入通道是「DCS/MES 历史站人工导出 CSV/Excel → U 盘摆渡 → 导入」，
 * 而**国内这类导出绝大多数是 GBK/GB18030**。适配器原先无条件
 * `buffer.toString('utf8')`，后果不是报错，而是中文表头与位号变成乱码 ⇒
 * 全部匹配不上 ⇒ 用户看到一屏乱码位号，完全无从判断是编码问题。
 * 首客验收 D4a 实测确认：坏编码文件不被拦，一路走到映射阶段才以"未映射"的面目出现。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 真 GBK 字节必须被正确解出中文（不是"不报错"就算过）；
 * ② UTF-8 常态不得被误判成 GBK（别把门修成"一律按 GBK 解"）；
 * ③ **换了编码必须回报给调用方并上屏**——悄悄替用户换编码，
 *    与悄悄改一个单位是同一类危险；
 * ④ 两种都解不干净时如实说"解不干净"，不假装成功。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const { decodeTextBuffer } = require(path.join(root, 'dist', 'services', 'file-adapters', 'shared'));
const { CsvFileAdapter } = require(path.join(root, 'dist', 'services', 'file-adapters', 'csv-adapter'));

const csvSource = fs.readFileSync(path.join(root, 'src', 'services', 'file-adapters', 'csv-adapter.ts'), 'utf8');
const panelSource = fs.readFileSync(
  path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');

/** GBK 字节：把一段中文按 GB18030 编码出来，避免在源码里手写魔法字节。 */
function gbk(text) {
  // Node 没有内置 GBK 编码器，只有解码器；用已知字节表覆盖本门要用到的字。
  const TABLE = {
    时: [0xCA, 0xB1], 间: [0xBC, 0xE4], 戳: [0xB4, 0xC1],
    反: [0xB7, 0xB4], 应: [0xD3, 0xA6], 器: [0xC6, 0xF7], 温: [0xCE, 0xC2], 度: [0xB6, 0xC8],
  };
  const out = [];
  for (const ch of text) {
    if (TABLE[ch]) out.push(...TABLE[ch]);
    else out.push(ch.charCodeAt(0)); // ASCII 原样
  }
  return Buffer.from(out);
}

// J15-1 真 GBK 字节必须解出正确中文，并如实回报 encoding=gbk。
{
  const buf = gbk('时间戳,反应器温度');
  // 前提校验：这段字节按 UTF-8 解确实是坏的，否则本用例什么也没证明。
  assert(buf.toString('utf8').includes('�'),
    'J15-1 夹具：构造的 GBK 字节按 UTF-8 解居然没坏，用例失去意义');
  const decoded = decodeTextBuffer(buf);
  assert.strictEqual(decoded.encoding, 'gbk', 'J15-1：未识别为 GBK');
  assert.strictEqual(decoded.lossy, false, 'J15-1：GBK 解码应当是干净的');
  assert.strictEqual(decoded.text, '时间戳,反应器温度',
    `J15-1：GBK 解码结果不对：${decoded.text}`);
  ok();
}

// J15-2 UTF-8 常态不得被误判——别把门修成"一律按 GBK 解"。
{
  const decoded = decodeTextBuffer(Buffer.from('时间戳,反应器温度', 'utf8'));
  assert.strictEqual(decoded.encoding, 'utf8', 'J15-2：UTF-8 被误判成了别的编码');
  assert.strictEqual(decoded.lossy, false, 'J15-2：UTF-8 不该被判为有损');
  assert.strictEqual(decoded.text, '时间戳,反应器温度', 'J15-2：UTF-8 解码结果不对');
  ok();
}

// J15-3 BOM 必须剥掉（两种编码路径都要剥）。
{
  const withBom = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('时间戳', 'utf8')]);
  assert.strictEqual(decodeTextBuffer(withBom).text, '时间戳', 'J15-3：UTF-8 BOM 未剥');
  ok();
}

// J15-4 两种编码都解不干净时如实标记 lossy，不假装成功。
{
  // 0xFF 0xFE 在 UTF-8 与 GB18030 里都不是合法起始字节
  const broken = Buffer.from([0x41, 0xFF, 0xFE, 0x42]);
  const decoded = decodeTextBuffer(broken);
  assert.strictEqual(decoded.lossy, true,
    'J15-4：解不干净时必须标 lossy，否则界面会把乱码当正常内容展示');
  ok();
}

// J15-5 流式 worker 把开头嗅探所得编码交给共享 CSV reader，而不是自己另写解码规则。
{
  const exec = csvSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l)).join('\n');
  // V6.9 I1：整份读入走 decodeTextBuffer，只读开头走 readHeadText（内部同一判定）；守的是「走了嗅探」，不是某个变量名。
  assert(/decodeTextBuffer\(|readHeadText\(/.test(exec), 'J15-5：CSV 适配器没有调用编码嗅探');
  // V6.9 F1：worker 委托共享行读取器；head.encoding 是与本次 recipe 同一开头窗口得出的编码判定。
  const worker = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'historian-stream-worker.ts'), 'utf8');
  const sharedRows = fs.readFileSync(path.join(root, 'src', 'services', 'file-adapters', 'csv-rows.ts'), 'utf8');
  assert(/import\s*\{\s*csvRows\s*\}\s*from\s*['"]\.\/file-adapters\/csv-rows['"]/.test(worker),
    'J15-5：流式 worker 未接共享 CSV 行读取器');
  assert(/const\s+head\s*=\s*readHeadText\(realPath,\s*IMPORT_BUDGET\.previewHeadBytes\)/.test(worker),
    'J15-5：worker 未从同一开头窗口取得编码判定');
  assert.strictEqual((worker.match(/csvRows\(realPath,\s*head\.encoding\)/g) || []).length, 2,
    'J15-5：worker 的计数与实际消费必须都把开头判定编码传给共享 reader');
  assert(/export\s+async\s+function\*\s+csvRows\(filePath:\s*string,\s*encoding:\s*'utf8'\s*\|\s*'gbk'\)/.test(sharedRows),
    'J15-5：共享 reader 没有显式接收编码参数');
  assert(/new\s+TextDecoder\(encoding\s*===\s*'gbk'\s*\?\s*'gb18030'\s*:\s*'utf-8'\)/.test(sharedRows),
    'J15-5：共享 reader 没有按传入读法选择 UTF-8/GB18030 解码');
  assert(!/buffer\.toString\('utf8'\)/.test(exec),
    "J15-5：CSV 适配器里仍留着 buffer.toString('utf8') 的硬解写法");
}

// J15-5 动态 + J15-6 端到端：真 GBK 字节经 shared reader 解码，适配器也回报 GBK。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j15-'));
  const file = path.join(dir, 'FCC-gbk.csv');
  fs.writeFileSync(file, Buffer.concat([
    gbk('时间戳,反应器温度'), Buffer.from('\n2026-06-01T00:00:00,500\n', 'utf8'),
  ]));
  return (async () => {
    const { readHeadText } = require(path.join(root, 'dist', 'services', 'file-adapters', 'read-recipe'));
    const { csvRows } = require(path.join(root, 'dist', 'services', 'file-adapters', 'csv-rows'));
    const head = readHeadText(file);
    assert.strictEqual(head.encoding, 'gbk', 'J15-5：共享流式读头未判为 GBK');
    const streamedRows = [];
    for await (const row of csvRows(file, head.encoding)) streamedRows.push(row);
    assert.deepStrictEqual(streamedRows[0], ['时间戳', '反应器温度'], 'J15-5：共享流式 reader 未按读头 GBK 解出表头');
    assert.deepStrictEqual(streamedRows[1], ['2026-06-01T00:00:00', '500'], 'J15-5：共享流式 reader 的数据行错误');
    ok();
    const parsed = await new CsvFileAdapter().parseLocalFile(file);
    assert.deepStrictEqual(parsed.header, ['时间戳', '反应器温度'],
      `J15-6：GBK 文件的表头没有解出中文：${JSON.stringify(parsed.header)}`);
    assert.strictEqual(parsed.encoding, 'gbk', 'J15-6：适配器未回报实际编码');
    fs.rmSync(dir, { recursive: true, force: true });
    ok();
    finish();
  })();
}

function finish() {
  // J15-7 编码必须上屏：换了编码却不告诉人，等于悄悄替用户改了数据的读法。
  {
    assert(/_encodingNoticeHtml\(pv\)/.test(panelSource), 'J15-7：导入面板没有渲染编码提示');
    assert(/文件编码：GBK/.test(panelSource), 'J15-7：缺少 GBK 告知文案');
    assert(/请核对上方位号中的中文是否正确/.test(panelSource),
      'J15-7：告知里没有请用户核对——自动换编码必须给人复核的机会');
    assert(/另存为 UTF-8/.test(panelSource), 'J15-7：解不干净时没有给出可执行的下一步');
    ok();
  }

  console.log(`TC67-J15 通过：${passed}/7`);
}
