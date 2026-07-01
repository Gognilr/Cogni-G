// One-off: extract mermaid blocks from SYSTEM_BLUEPRINT.md and render each to PNG
// via Playwright + mermaid (CDN). Run: node scripts/render-blueprint.js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

// CLI: node render-blueprint.js [mdPath] [outDir]
const MD = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, '..', 'docs', 'V3.0', 'SYSTEM_BLUEPRINT.md');
const OUT = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(__dirname, '..', 'docs', 'V3.0', 'blueprint-assets');

// extract mermaid blocks; name each by the nearest preceding `<!-- fig:NAME -->`
function extractMermaid(md) {
  const lines = md.split('\n');
  const blocks = [];
  let lastFig = null;
  for (let i = 0; i < lines.length; i++) {
    const fm = lines[i].match(/<!--\s*fig:([a-zA-Z0-9_-]+)\s*-->/);
    if (fm) { lastFig = fm[1]; continue; }
    if (lines[i].trim() === '```mermaid') {
      const body = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '```') { body.push(lines[i]); i++; }
      blocks.push({ name: lastFig, code: body.join('\n').trim() });
      lastFig = null;
    }
  }
  return blocks;
}

async function render(browser, code, baseName, scale, fontSize) {
  const page = await browser.newPage({ deviceScaleFactor: scale });
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <script src="https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js"></script>
  <style>body{margin:0;background:#fff;font-family:'Segoe UI','Microsoft YaHei',sans-serif}
  #c{display:inline-block;padding:28px;background:#fff}
  .mermaid svg{max-width:none!important;height:auto!important}</style></head>
  <body><div id="c"><pre class="mermaid">${code.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</pre></div>
  <script>
    mermaid.initialize({startOnLoad:false, theme:'default',
      themeVariables:{fontSize:'${fontSize}px', fontFamily:"'Microsoft YaHei','Segoe UI',sans-serif"},
      flowchart:{htmlLabels:false,curve:'basis',nodeSpacing:55,rankSpacing:65,padding:14},
      sequence:{actorFontSize:16,noteFontSize:15,messageFontSize:15},
      er:{fontSize:15},
      securityLevel:'loose', maxTextSize:500000});
    window.__done=false;
    mermaid.run().then(()=>{window.__done=true;}).catch(e=>{window.__err=String(e);window.__done=true;});
  </script></body></html>`;
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.waitForFunction('window.__done === true', { timeout: 60000 });
  const err = await page.evaluate('window.__err || null');
  if (err) { console.error('  ! mermaid error:', err); await page.close(); return false; }

  // ── vector SVG (crisp at any zoom) ──
  const svg = await page.evaluate(() => {
    const s = document.querySelector('#c svg');
    if (!s) return null;
    if (!s.getAttribute('xmlns')) s.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    // inject an opaque white background rect as the first child (no duplicate attrs)
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '0'); rect.setAttribute('y', '0');
    rect.setAttribute('width', '100%'); rect.setAttribute('height', '100%');
    rect.setAttribute('fill', '#ffffff');
    s.insertBefore(rect, s.firstChild);
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + s.outerHTML;
  });
  if (svg) fs.writeFileSync(path.join(OUT, baseName + '.svg'), svg, 'utf-8');

  // ── high-DPI PNG (for Word embedding) ──
  const el = await page.$('#c');
  await el.screenshot({ path: path.join(OUT, baseName + '.png') });

  const dims = await page.evaluate(() => {
    const s = document.querySelector('#c svg');
    const b = s.getBoundingClientRect();
    return { w: Math.round(b.width), h: Math.round(b.height) };
  });
  await page.close();
  console.log(`  ✓ ${baseName}  svg + png  (${dims.w}x${dims.h} css, x${scale})`);
  return true;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const md = fs.readFileSync(MD, 'utf-8');
  const blocks = extractMermaid(md);
  console.log(`found ${blocks.length} mermaid blocks in ${path.basename(MD)}`);
  // legacy fixed names for the architecture blueprint (no fig markers there)
  const legacy = ['panorama', 'chain-deep-analysis', 'chain-three-track', 'chain-desensitization', 'er-diagram'];
  const exe = path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1217', 'chrome-win64', 'chrome.exe');
  const browser = await chromium.launch({ executablePath: exe });
  for (let i = 0; i < blocks.length; i++) {
    const name = blocks[i].name || legacy[i] || `diagram-${i+1}`;
    const dense = (name === 'panorama' || name.startsWith('menu') || name.startsWith('overview') || name.includes('mindmap'));
    const scale    = dense ? 4 : 3;
    const fontSize = dense ? 18 : 16;
    await render(browser, blocks[i].code, name, scale, fontSize);
  }
  await browser.close();
  console.log('done.');
})().catch(e => { console.error(e); process.exit(1); });
