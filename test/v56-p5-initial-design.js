/* V5.6 P5：真实 SQLite 回归，验证分类实际采样、整数取整、中心点/重复点与随机运行顺序。 */
const assert = require('assert');
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p5-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'p5.db'));
    const db = database.getDatabase();
    const { doeService } = require(path.join(root, 'dist', 'services', 'doe-service'));
    const stamp = Date.now();
    const campaign = doeService.createCampaign({
      name: `P5-${stamp}`, process_code: `P5_PC_${stamp}`, objective: `p5_y_${stamp}`,
      factors: [
        { field_code: `p5_temp_${stamp}`, factor_type: 'continuous', low: 10, high: 20, unit: '℃', constraint: { design: { center_points: 2, replicates: 1 } } },
        { field_code: `p5_count_${stamp}`, factor_type: 'integer', low: 1, high: 9, unit: null },
        { field_code: `p5_cat_${stamp}`, factor_type: 'categorical', levels: ['A', 'B', 'C'], unit: null },
      ],
    });
    const rows = await doeService.suggestNextRound(campaign.id, 'auto', 3);
    assert.strictEqual(rows.length, 6, '3 LHS + 2 center + 1 replicate');
    const payloads = rows.map(row => JSON.parse(row.suggested_json));
    assert(payloads.filter(item => item.design_role === 'center_point').length === 2, '中心点必须保留重复');
    assert(payloads.some(item => item.design_role === 'replicate'), '必须生成重复点');
    assert(payloads.every(item => ['A', 'B', 'C'].includes(item.point[`p5_cat_${stamp}`])), '分类因子必须实际进入初始设计点');
    assert(payloads.every(item => Number.isInteger(item.point[`p5_count_${stamp}`])), '整数因子必须取整');
    const orders = rows.map(row => Number(row.random_order)).sort((a, b) => a - b);
    assert.deepStrictEqual(orders, [1, 2, 3, 4, 5, 6], '每个运行必须有独立随机运行顺序');
    console.log('V5.6 P5 initial design regression passed');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
