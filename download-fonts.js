/**
 * 工智策离线字体自动化部署脚本 (download-fonts.js)
 * 规范来源：工智策本地离线抗疲劳字体操作手册 §二（全栈离线打包版）
 * 特性：双镜像冗余备用通道，HTTPS 重定向自动追踪，纯原生无外部依赖
 * 用法：在项目根目录下执行 `node download-fonts.js`
 *
 * 字体选型依据：
 *   Inter（Latin 子集）：无衬线抗疲劳正文字体，彻底解决高密数字扫视疲劳
 *   JetBrains Mono（Latin 子集）：防错觉等宽数字字体（0带斜线/1带底托）
 * 体积：四个 woff2 文件合计约 56KB（vs 全中文字体包 8-20MB）
 * 兼容：100% 离线，无需联网，适用隔离工控机 / Windows 7/10/11
 */
const fs   = require('fs');
const path = require('path');
const https = require('https');

// 目标静态目录（与项目 renderer 路径一致）
const TARGET_DIR = path.join(__dirname, 'src', 'renderer', 'assets', 'fonts');

// 字体配置组（Fontsource Latin 精简子集 woff2 规范）
const FONTS_CONFIG = [
  {
    name:    'Inter-Regular.woff2',
    primary: 'https://unpkg.com/@fontsource/inter@5.0.17/files/inter-latin-400-normal.woff2',
    backup:  'https://fastly.jsdelivr.net/npm/@fontsource/inter@5.0.17/files/inter-latin-400-normal.woff2'
  },
  {
    name:    'Inter-SemiBold.woff2',
    primary: 'https://unpkg.com/@fontsource/inter@5.0.17/files/inter-latin-600-normal.woff2',
    backup:  'https://fastly.jsdelivr.net/npm/@fontsource/inter@5.0.17/files/inter-latin-600-normal.woff2'
  },
  {
    name:    'JetBrainsMono-Regular.woff2',
    primary: 'https://unpkg.com/@fontsource/jetbrains-mono@5.0.17/files/jetbrains-mono-latin-400-normal.woff2',
    backup:  'https://fastly.jsdelivr.net/npm/@fontsource/jetbrains-mono@5.0.17/files/jetbrains-mono-latin-400-normal.woff2'
  },
  {
    name:    'JetBrainsMono-Bold.woff2',
    primary: 'https://unpkg.com/@fontsource/jetbrains-mono@5.0.17/files/jetbrains-mono-latin-700-normal.woff2',
    backup:  'https://fastly.jsdelivr.net/npm/@fontsource/jetbrains-mono@5.0.17/files/jetbrains-mono-latin-700-normal.woff2'
  }
];

// 递归确保目录存在
if (!fs.existsSync(TARGET_DIR)) {
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  console.log(`[INFO] 成功建立离线存储资产夹: ${TARGET_DIR}`);
}

/**
 * 核心：支持自动重定向和超时机制的 HTTPS 下载函数
 */
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);

    const request = https.get(url, { timeout: 15000 }, (response) => {
      // 追踪 HTTP 301/302 重定向
      if (response.statusCode === 301 || response.statusCode === 302) {
        file.close();
        fs.unlinkSync(dest); // 清理临时空文件
        return download(response.headers.location, dest).then(resolve).catch(reject);
      }

      if (response.statusCode !== 200) {
        file.close();
        fs.unlink(dest, () => {});
        return reject(new Error(`HTTP STATUS ${response.statusCode}`));
      }

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        resolve();
      });
    });

    request.on('error', (err) => {
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    });

    request.on('timeout', () => {
      request.destroy();
      file.close();
      fs.unlink(dest, () => {});
      reject(new Error('请求超时'));
    });
  });
}

/**
 * 带有备用镜像机制的下载流控制
 */
async function run() {
  console.log('====================================================');
  console.log('  工智策 100% 离线抗疲劳字体抓取服务 (联网开发端)  ');
  console.log('====================================================\n');

  let successCount = 0;

  for (const font of FONTS_CONFIG) {
    const destPath = path.join(TARGET_DIR, font.name);
    console.log(`[抓取中] 正在获取 ${font.name}...`);

    try {
      // 优先从主源（UNPKG）下载
      await download(font.primary, destPath);
      console.log(`[✓ 成功] 已通过主通道载入: ${font.name}`);
      successCount++;
    } catch (primaryError) {
      console.warn(`[⚠️  提示] 主通道获取 ${font.name} 失败，正在切换至容灾备用源...`);
      try {
        // 备用源（jsDelivr / Fastly CDN）
        await download(font.backup, destPath);
        console.log(`[✓ 成功] 已通过备用通道成功救灾: ${font.name}`);
        successCount++;
      } catch (backupError) {
        console.error(`[❌ 失败] 字体 ${font.name} 离线下载失败。`);
        console.error(`       主通道异常: ${primaryError.message}`);
        console.error(`       备用通道异常: ${backupError.message}`);
      }
    }
  }

  console.log('\n====================================================');
  if (successCount === FONTS_CONFIG.length) {
    console.log('  [SUCCESS] 所有离线抗疲劳字体已安全落盘并就绪！ ');
    console.log('  请运行 `npm run build` 进行离线安装包编译打包。');
  } else {
    console.log(`  [WARNING] 抓取未全部完成 (${successCount}/${FONTS_CONFIG.length})`);
    console.log('  请检查本地开发机代理设置或网络后重新运行。');
  }
  console.log('====================================================');
}

run();
