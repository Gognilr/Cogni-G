'use strict';

/**
 * V6.3 Q1：数据工厂版本化与漂移守卫测试域（SDF3）。
 */
async function runDataFactoryVersioning({
  R, testDir, path, fs, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SDF3 数据工厂·版本化（V6.0 DF3：数据集指纹 + 登记漂移守卫 + 拓扑变异跑通）');
  {
    let dfGen3 = null, dfReg3 = null;
    try { dfGen3 = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* skip below */ }
    try { dfReg3 = require(path.join(R, 'dist/tools/data-factory/registry')); } catch (e) { /* skip below */ }
    const SCEN_DIR3 = path.join(R, 'src/tools/data-factory/scenarios');
    const REGISTRY_PATH3 = path.join(SCEN_DIR3, '..', 'dataset-registry.json');
    const minimalPath3 = path.join(SCEN_DIR3, 'minimal-3node.json');

    if (!dfGen3 || !dfReg3 || !fs.existsSync(minimalPath3)) { skip('数据工厂未编译或场景/登记表缺失（dist/tools/data-factory）'); }
    else {
      // ── ① 数据集指纹：确定性 + dataset_version 出现在 manifest + validateScenario 校验 ──
      await t('SDF3-1 dataset_version 出现在 manifest 中且等于场景声明值', () => {
        const r = dfGen3.generate({ scenarioPath: minimalPath3, outDir: path.join(testDir, 'df3_ver') });
        const { scenario } = dfGen3.loadScenario(minimalPath3);
        assertEq(r.manifest.dataset_version, scenario.dataset_version, 'manifest.dataset_version 应等于场景声明值');
        assert(typeof r.manifest.dataset_sha256 === 'string' && r.manifest.dataset_sha256.length === 64, 'manifest.dataset_sha256 应为 64 位十六进制串');
        assertEq(r.datasetSha256, r.manifest.dataset_sha256, 'GenerateResult.datasetSha256 应与 manifest.dataset_sha256 一致');
      });

      await t('SDF3-2 确定性铁律：同 seed 两跑 dataset_sha256 逐字节一致', () => {
        const outA = path.join(testDir, 'df3_det_a');
        const outB = path.join(testDir, 'df3_det_b');
        const a = dfGen3.generate({ scenarioPath: minimalPath3, outDir: outA });
        const b = dfGen3.generate({ scenarioPath: minimalPath3, outDir: outB });
        assertEq(a.datasetSha256, b.datasetSha256, '两次生成 dataset_sha256 应一致（数据工厂输出漂移即违反确定性）');
      });

      await t('SDF3-3 validateScenario：缺 dataset_version 的场景被阻断式拒绝', () => {
        const { scenario } = dfGen3.loadScenario(minimalPath3);
        const bad = { ...scenario };
        delete bad.dataset_version;
        let threw = false;
        try { dfGen3.validateScenario(bad); } catch (e) { threw = /dataset_version/.test(e.message); }
        assert(threw, '缺 dataset_version 应被拒（V6.0 DF3 版本化要求）');
      });

      // ── ② 登记表漂移守卫：逐条重新 generate() 比对 dataset_sha256 ──
      await t('SDF3-4 数据集登记表逐条漂移守卫：dataset-registry.json 全部条目 dataset_sha256 与登记值一致', () => {
        const entries = dfReg3.loadDatasetRegistry(REGISTRY_PATH3);
        assertGt(entries.length, 0, '登记表应至少有一条');
        for (const e of entries) {
          const scenPath = path.join(SCEN_DIR3, e.scenario_file);
          const r = dfGen3.generate({ scenarioPath: scenPath, outDir: path.join(testDir, 'df3_registry_' + e.dataset_id) });
          assertEq(
            r.datasetSha256, e.expected_dataset_sha256,
            `数据集「${e.dataset_id}」实际 dataset_sha256=${r.datasetSha256} ≠ 登记值 ${e.expected_dataset_sha256}——` +
            `数据工厂输出已变；若属有意变更请更新 dataset-registry.json 中该项 expected_dataset_sha256 并升 dataset_version`
          );
        }
      });

      // ── ③ 拓扑变异工装：以 minimal-3node（inline）为基座，程序化生成合法变体并逐一跑通 ──
      const baseScenario3 = JSON.parse(fs.readFileSync(minimalPath3, 'utf8'));
      const deepClone3 = (v) => JSON.parse(JSON.stringify(v));

      // 变体①「加设备」：n_rx→n_sink 之间插入一个缓冲节点 n_buf 并重连
      function mutateAddBuffer(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-add-buffer';
        s.inline.nodes.push({ node_id: 'n_buf', node_code: 'BUF-01', display_name: '缓冲罐' });
        s.inline.edges = s.inline.edges.filter((e) => e.edge_id !== 'e2');
        s.inline.edges.push({ edge_id: 'e2a', from_node: 'n_rx', to_node: 'n_buf', medium: '半成品' });
        s.inline.edges.push({ edge_id: 'e2b', from_node: 'n_buf', to_node: 'n_sink', medium: '产品' });
        s.roles.n_buf = 'buffer';
        return s;
      }
      // 变体②「减设备」：在①的基础上再撤掉缓冲节点、直连 n_rx→n_sink（验证减设备重连路径）
      function mutateRemoveBuffer(base) {
        const s = mutateAddBuffer(base);
        s.dataset_id = 'mut-remove-buffer';
        s.inline.nodes = s.inline.nodes.filter((n) => n.node_id !== 'n_buf');
        s.inline.edges = s.inline.edges.filter((e) => e.edge_id !== 'e2a' && e.edge_id !== 'e2b');
        s.inline.edges.push({ edge_id: 'e2', from_node: 'n_rx', to_node: 'n_sink', medium: '产品' });
        delete s.roles.n_buf;
        return s;
      }
      // 变体③「改循环」：缩短周期时长并新增检修窗
      function mutateChangeCycle(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-change-cycle';
        s.calendar.cycle_hours = 12;
        s.calendar.maintenance_windows = [{ start_day: 2, end_day: 2 }];
        return s;
      }
      // 变体④「换周期结构」：跨度加倍 + 三班制
      function mutateChangePeriodStructure(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-period-structure';
        s.span_days = 8;
        s.calendar.shifts = ['白班', '中班', '夜班'];
        return s;
      }
      // 变体⑤「加设备（新增转化节点）」：串联第二个转化节点 n_rx2→新 sink，含自有收率式/质量字段
      function mutateAddTransformNode(base) {
        const s = deepClone3(base);
        s.dataset_id = 'mut-add-transform';
        s.inline.fields.push({ field_code: 'mn2_prod_purity', field_name: '二级产品纯度', unit: '%', standard_field_type: 'concentration', field_category: 'product', precision_abs: 0.1 });
        s.inline.nodes.push({ node_id: 'n_rx2', node_code: 'RX-02', display_name: '反应器2' });
        s.inline.nodes.push({ node_id: 'n_sink2', node_code: 'SNK-02', display_name: '产品出口2' });
        s.inline.edges.push({ edge_id: 'e3', from_node: 'n_rx', to_node: 'n_rx2', medium: '半成品' });
        s.inline.edges.push({ edge_id: 'e4', from_node: 'n_rx2', to_node: 'n_sink2', medium: '产品2' });
        s.inline.node_metrics.push({ node_id: 'n_sink2', field_code: 'mn2_prod_purity' });
        s.roles.n_rx2 = 'transform';
        s.roles.n_sink2 = 'sink';
        s.transforms.push({
          node_id: 'n_rx2',
          outputs: [
            { name: '产品2', is_product: true, batch_type: '产品2', yield_expr: { t: 'const', v: 0.6 } },
            { name: '损耗2', closing: true },
          ],
          qualities: [
            { field_code: 'mn2_prod_purity', expr: { t: 'bin', op: '-', l: { t: 'const', v: 96 }, r: { t: 'bin', op: '*', l: { t: 'const', v: 0.01 }, r: { t: 'field', code: 'mn_feed_conc' } } } },
          ],
        });
        return s;
      }

      const variants3 = [
        ['加设备-插入缓冲节点', mutateAddBuffer],
        ['减设备-撤掉缓冲节点', mutateRemoveBuffer],
        ['改循环-缩短周期+检修窗', mutateChangeCycle],
        ['换周期结构-跨度加倍+三班制', mutateChangePeriodStructure],
        ['加设备-串联第二转化节点', mutateAddTransformNode],
      ];

      for (const [label, mutate] of variants3) {
        await t(`SDF3-5 拓扑变异跑通「${label}」：generate() 不抛错 + 守恒闭合 + 血缘自洽 + 全套文件产出`, () => {
          const scen = mutate(baseScenario3);
          const scenPath = path.join(testDir, `df3_variant_${scen.dataset_id}.json`);
          fs.writeFileSync(scenPath, JSON.stringify(scen), 'utf8');
          const r = dfGen3.generate({ scenarioPath: scenPath, outDir: path.join(testDir, 'df3_variants') });

          assertGt(r.pipeline.cycles.length, 0, `变体「${label}」应产生生产周期`);
          assert(r.ledger.mass_balance.max_abs_cycle_residual < 1e-9, `变体「${label}」守恒层应闭合（残差 ${r.ledger.mass_balance.max_abs_cycle_residual}）`);

          // 血缘自洽：掺混批组分 ⊆ 采购批；进料批引用的掺混批均存在（本工装不含 batch_break 病理）
          const lotIds = new Set(r.ledger.lineage.lots.map((l) => l.lot_id));
          for (const b of r.ledger.lineage.blends) {
            for (const lid of b.component_lot_ids) assert(lotIds.has(lid), `变体「${label}」掺混组分 ${lid} 应可溯到采购批`);
          }
          const blendIds = new Set(r.ledger.lineage.blends.map((b) => b.blend_id));
          for (const f of r.ledger.lineage.feeds) assert(blendIds.has(f.blend_id), `变体「${label}」进料批 ${f.feed_id} 应可溯到掺混批`);

          // 全套文件产出：manifest/ledger/dcs/handover×10
          const root = r.outPath;
          assert(fs.existsSync(path.join(root, 'manifest.json')), `变体「${label}」缺 manifest.json`);
          assert(fs.existsSync(path.join(root, 'truth/ledger.json')), `变体「${label}」缺 truth/ledger.json`);
          assert(fs.existsSync(path.join(root, 'dcs')), `变体「${label}」缺 dcs 目录`);
          for (let i = 1; i <= 10; i++) {
            const found = fs.readdirSync(path.join(root, 'handover')).some((f) => f.startsWith(String(i).padStart(2, '0') + '_'));
            assert(found, `变体「${label}」缺交接模板 ${i}`);
          }
        });
      }
    }
  }

  // ══ SA1 V6.0 A1 运行模式（DEMO/DEVELOPMENT/PRODUCTION）══════════════════════
  // 覆盖：模式档案 CRUD + 唯一 active 约束 / PRODUCTION 禁 demo seed（TC-RUNTIME-001）/
  //       禁测试模型激活 / 禁降级出正式建议 / v44 迁移四路径。
}

module.exports = { run: runDataFactoryVersioning };

