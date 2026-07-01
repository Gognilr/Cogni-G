'use strict';
/**
 * 图标套图生成脚本
 * 使用 Electron nativeImage 从 img/logo.png 生成所有所需尺寸
 * 运行：npx electron scripts/generate-icons.js
 */
const { app, nativeImage } = require('electron');
const path = require('path'), fs = require('fs');

app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const ROOT = path.join(__dirname, '..');
  const SRC  = path.join(ROOT, 'img', 'logo.png');
  const PNG_DIR = path.join(ROOT, 'img', 'png');

  if (!fs.existsSync(SRC)) {
    console.error('找不到源文件:', SRC); process.exit(1);
  }
  fs.mkdirSync(PNG_DIR, { recursive: true });

  const src = nativeImage.createFromPath(SRC);
  console.log('源图标尺寸:', src.getSize());

  // 生成各尺寸 PNG
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  for (const s of sizes) {
    const resized = src.resize({ width: s, height: s, quality: 'best' });
    const outPath = path.join(PNG_DIR, `gongzhice_icon_${s}.png`);
    fs.writeFileSync(outPath, resized.toPNG());
    console.log(`✓ ${outPath} (${s}×${s})`);
  }

  // 生成 Windows ICO（多尺寸嵌入 PNG 格式的 ICO）
  // ICO 格式规范：ICONDIR + N×ICONDIRENTRY + N×图像数据
  const icoSizes = [16, 32, 48, 64, 128, 256];
  const pngBuffers = icoSizes.map(s => {
    const r = src.resize({ width: s, height: s, quality: 'best' });
    return r.toPNG();
  });

  // 写 ICO 文件
  const n = icoSizes.length;
  let offset = 6 + n * 16; // ICONDIR(6) + N×ICONDIRENTRY(16)
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);  // reserved
  header.writeUInt16LE(1, 2);  // type: ICO
  header.writeUInt16LE(n, 4);  // count

  const entries = [];
  const images  = [];
  for (let i = 0; i < n; i++) {
    const s = icoSizes[i];
    const buf = pngBuffers[i];
    const entry = Buffer.alloc(16);
    entry.writeUInt8(s === 256 ? 0 : s, 0);  // width (0=256)
    entry.writeUInt8(s === 256 ? 0 : s, 1);  // height
    entry.writeUInt8(0, 2);   // color count
    entry.writeUInt8(0, 3);   // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(buf.length, 8);  // size of image
    entry.writeUInt32LE(offset, 12);     // offset to image
    entries.push(entry);
    images.push(buf);
    offset += buf.length;
  }

  const icoPath = path.join(ROOT, 'img', 'gongzhice_windows_icon.ico');
  fs.writeFileSync(icoPath, Buffer.concat([header, ...entries, ...images]));
  console.log(`✓ ${icoPath} (${n} 尺寸)`);

  // 拷贝 256 作为主 logo（供 tray 等使用）
  const logo256 = path.join(PNG_DIR, 'gongzhice_icon_256.png');
  fs.copyFileSync(logo256, path.join(ROOT, 'img', 'gongzhice_app_icon.png'));
  console.log(`✓ img/gongzhice_app_icon.png (256×256 应用图标)`);

  // 小尺寸托盘图标（16 已生成）
  console.log('\n✅ 所有图标生成完成！');
  console.log('img/png/ 目录：', fs.readdirSync(PNG_DIR).join(', '));
  console.log('img/ 根目录 ico：', fs.readdirSync(path.join(ROOT,'img')).filter(f=>f.endsWith('.ico')||f.endsWith('.png')).join(', '));

  process.exit(0);
});
