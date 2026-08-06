'use strict';

/** V6.3 Q1：V6.0 B3 六层包来源贯穿领域。 */
async function run({
  R, testDir, path, fs, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SB3 · V6.0 B3 六层包来源贯穿（provenance 兄弟键 · 生产模式缺源阻断 · ML 契约键位不变）');
  {
    let dpRepoB3 = null, rtmB3 = null, ctxB3 = null;
    try {
      dpRepoB3 = require(path.join(R, 'dist/services/data-point-repository'));
      rtmB3    = require(path.join(R, 'dist/services/runtime-mode-service'));
      ({ taskContextBuilder: ctxB3 } = require(path.join(R, 'dist/services/task-context-builder')));
    } catch (e) { /* skip below */ }

    const sb3Path = path.join(testDir, 'sb3_b3_fixture.db');
    try { fs.rmSync(sb3Path, { force: true }); } catch (_) {}
    let sb3db = null;
    if (dpRepoB3 && rtmB3 && ctxB3 && graphRepo) {
      try { sb3db = dbMod.initDatabase(sb3Path); }
      catch (e) { console.log(`${C.yellow}⚠ SB3 建库失败: ${e.message}${C.reset}`); }
    }

    if (!sb3db) { skip('SB3 依赖缺失（dist 未编译 / 建库失败）'); }
    else {
      // FILE 来源证据完备性（v46 CHECK：acquisition_source='FILE' 时 source_system/
      // source_file_sha256/source_locator/import_batch_id/source_declared_by/source_declared_at
      // 六项必须齐全）。先造一条真实 historian_import_batches 行供 import_batch_id 外键引用。
      const sb3BatchId = sb3db.prepare(
        "INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, imported_by) VALUES (?, ?, ?, 'imported', ?)"
      ).run('sb3_fixture.csv', 'b3'.padEnd(64, '0'), 1, '测试').lastInsertRowid;
      const sb3FileEvidence = {
        sourceFileSha256: 'b3'.padEnd(64, '0'),
        sourceLocator: 'sb3_fixture.csv#row1',
        importBatchId: Number(sb3BatchId),
        sourceDeclaredBy: '测试',
        sourceDeclaredAt: '2026-07-25T08:00:00.000Z',
      };
      // ── 图谱骨架：source / 设备 / sample / sink 各一，测点均外发（B3_ 前缀防撞码）──
      graphRepo.upsertField({ field_code:'B3_RAW_PURITY', field_name:'原料纯度', unit:'%',  field_category:'raw_material' });
      graphRepo.upsertField({ field_code:'B3_REACT_TEMP', field_name:'反应温度', unit:'℃', field_category:'process', safe_range_min:50, safe_range_max:300, constraint_type:'hard' });
      graphRepo.upsertField({ field_code:'B3_INTER_CONV', field_name:'中间转化率', unit:'%', field_category:'intermediate' });
      graphRepo.upsertField({ field_code:'B3_PROD_GRADE', field_name:'产品纯度', unit:'%',  field_category:'product' });
      const b3src   = graphRepo.addNode({ nodeType:'source',  displayName:'B3进料罐',   parentAreaCode:'B3-AREA', parentStageCode:'B3-FEED' });
      const b3react = graphRepo.addNode({ nodeType:'reactor', displayName:'B3反应器',   parentAreaCode:'B3-AREA', parentStageCode:'B3-RXN' });
      const b3smpl  = graphRepo.addNode({ nodeType:'sample',  displayName:'B3采样点',   parentAreaCode:'B3-AREA', parentStageCode:'B3-RXN' });
      const b3sink  = graphRepo.addNode({ nodeType:'sink',    displayName:'B3产品出口', parentAreaCode:'B3-AREA', parentStageCode:'B3-PROD' });
      graphRepo.bindMetric({ node_id:b3src.node_id,   field_code:'B3_RAW_PURITY', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3react.node_id, field_code:'B3_REACT_TEMP', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3smpl.node_id,  field_code:'B3_INTER_CONV', sort_order:1, is_external_send:1 });
      graphRepo.bindMetric({ node_id:b3sink.node_id,  field_code:'B3_PROD_GRADE', sort_order:1, is_external_send:1 });

      const findL2 = (p, fc) => (p.layer2_raw_material || []).flatMap(e => e.metrics || []).find(m => m.field_code === fc);
      const findL3 = (p, fc) => (p.layer3_process_dynamic || [])
        .flatMap(a => a.stages || []).flatMap(s => s.units || []).flatMap(u => u.metrics || [])
        .find(m => m.field_code === fc);
      const findL4 = (p, fc) => (p.layer4_intermediate || []).find(r => r.result_code === fc);
      const findL5 = (p, fc) => (p.layer5_product_quality || []).find(x => x.field_code === fc);
      const findL6 = (p, fc) => (p.layer6_constraint_boundary || []).find(c => c.field_code === fc);
      const findUnit = (p) => (p.layer3_process_dynamic || [])
        .flatMap(a => a.stages || []).flatMap(s => s.units || []).find(u => u.unit_name === 'B3反应器');

      // ── ① 研发模式：缺来源不阻断，一律标 Unknown ────────────────────────────
      rtmB3.switchMode('DEVELOPMENT', { name: '测试' }, sb3db);
      let devPkg = null;
      let b3UnknownFields = [];

      await t('SB3-1 DEVELOPMENT 模式：全字段无血缘 → 不阻断，每个字段带 provenance 且标 Unknown', () => {
        devPkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertNotNull(devPkg, '研发模式应正常返回六层包');
        for (const m of [findL2(devPkg,'B3_RAW_PURITY'), findL3(devPkg,'B3_REACT_TEMP'),
                         findL4(devPkg,'B3_INTER_CONV'), findL5(devPkg,'B3_PROD_GRADE'),
                         findL6(devPkg,'B3_REACT_TEMP')]) {
          assertNotNull(m, '各层字段应存在');
          assertNotNull(m.provenance, '每个字段值必须携带 provenance');
          assertEq(m.provenance.is_unknown, true, '无血缘时应标 Unknown');
          assertEq(m.provenance.source_system, 'UNKNOWN', '未知来源 source_system=UNKNOWN');
          assertEq(m.provenance.value_kind, 'ASSUMED', '复用 B1 ValueKind 枚举，不得另造');
          assertEq(m.provenance.quality_grade, 'C', '研发模式未知来源=C 级（不 BLOCKED）');
          assert(Array.isArray(m.provenance.transformation_history), 'transformation_history 必须是数组');
        }
        assertNotNull(devPkg.provenance_summary, '应有顶层 provenance_summary 旁路块');
        assertEq(devPkg.provenance_summary.runtime_mode, 'DEVELOPMENT');
        assertEq(devPkg.provenance_summary.blocked, false, '研发模式不阻断');
        b3UnknownFields = devPkg.provenance_summary.unknown_fields.slice();
        for (const fc of ['B3_RAW_PURITY','B3_REACT_TEMP','B3_INTER_CONV','B3_PROD_GRADE']) {
          assert(b3UnknownFields.includes(fc), `unknown_fields 应含 ${fc}`);
        }
      });

      // ── ② 变换历史透传（B1 血缘 → 六层包）──────────────────────────────────
      await t('SB3-2 变换历史 / 四正交维度从 data_lineage_records 透传到六层包', () => {
        dpRepoB3.recordDataPoint(sb3db, 'task', 'sb3-task', {
          value: 502.5, unit: '℃', timestamp: '2026-07-25T08:00:00.000Z',
          sourceSystem: 'LIMS_FILE_EXPORT', sourceTag: 'TI-3011',
          valueKind: 'OBSERVED', acquisitionSource: 'FILE',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          originalValue: 775.65,
          transformationHistory: [
            { type: 'unit_convert', from: 'K', to: '℃', by: 'unit-service', at: '2026-07-25T08:00:01.000Z', note: 'K-273.15' },
          ],
          version: 2,
          ...sb3FileEvidence,
        }, 'B3_REACT_TEMP');

        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        const m = findL3(pkg, 'B3_REACT_TEMP');
        assertNotNull(m, 'layer3 应含 B3_REACT_TEMP');
        assertEq(m.provenance.is_unknown, false, '有血缘行时不应再标 Unknown');
        assertEq(m.provenance.source_system, 'LIMS_FILE_EXPORT', '来源系统应透传');
        assertEq(m.provenance.source_tag, 'TI-3011', '来源位号应透传');
        assertEq(m.provenance.value_kind, 'OBSERVED', '数值性质应透传');
        assertEq(m.provenance.acquisition_source, 'FILE', '采集来源应透传');
        assertEq(m.provenance.verification_status, 'VERIFIED', '核验状态应透传');
        assertEq(m.provenance.quality_grade, 'A', '质量等级应透传');
        assertEq(m.provenance.timestamp, '2026-07-25T08:00:00.000Z', '数据时间应透传');
        assertEq(m.provenance.transformation_history.length, 1, '变换历史应透传');
        assertEq(m.provenance.transformation_history[0].type, 'unit_convert', '变换步骤类型应原样透传');
        assert(typeof m.provenance.lineage_id === 'string' && m.provenance.lineage_id.length > 0, '应带 lineage_id 供血缘下钻');
        // layer6 同字段共享同一来源画像
        assertEq(findL6(pkg, 'B3_REACT_TEMP').provenance.source_system, 'LIMS_FILE_EXPORT', 'layer6 约束项同样带来源');
      });

      // ── ③ ML 契约键位保真（全局裁定 8）────────────────────────────────────
      await t('SB3-3 ML 契约：剥掉 provenance 后各层键集与改造前逐键一致（键名/顺序/嵌套形状均不变）', () => {
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        const keys = (o) => JSON.stringify(Object.keys(o).filter(k => k !== 'provenance'));
        assertEq(keys(findL2(pkg,'B3_RAW_PURITY')),
          JSON.stringify(['field_code','field_name','value','unit','is_external_send']),
          'layer2 metric 键集不得变化');
        assertEq(keys(findL3(pkg,'B3_REACT_TEMP')),
          JSON.stringify(['field_code','field_name','setpoint_value','actual_value','average_value','max_value','min_value','fluctuation_value','setpoint_deviation_ratio','unit','is_external_send']),
          'layer3 metric 键集不得变化（What-if 覆盖写 actual_value 的落点）');
        assertEq(keys(findL4(pkg,'B3_INTER_CONV')),
          JSON.stringify(['result_code','result_name','current_value','target_value','deviation_value','target_deviation_ratio','conclusion_flag','unit','node_id','node_name']),
          'layer4 键集不得变化');
        assertEq(keys(findL5(pkg,'B3_PROD_GRADE')),
          JSON.stringify(['field_code','field_name','current_value','target_value','actual_value','deviation_value','target_deviation_ratio','grade_result','unit','node_id','node_name']),
          'layer5 键集不得变化');
        assertEq(keys(findL6(pkg,'B3_REACT_TEMP')),
          JSON.stringify(['field_code','field_name','unit','actual_value','safe_range','constraint_type']),
          'layer6 键集不得变化');
        // 嵌套形状：area → stages → units → metrics 四级不变，且 unit 层无新增键
        assertEq(keys(findUnit(pkg)),
          JSON.stringify(['unit_code','unit_name','unit_type','equipment_class_desc','is_key_unit','node_id','metrics']),
          'layer3 unit 键集不得变化');
        // feature 键仍是真实 field_code（不得被伪名/包裹替换）
        assertEq(findL3(pkg,'B3_REACT_TEMP').field_code, 'B3_REACT_TEMP', 'feature 键必须仍是真实 field_code');
        // What-if 嵌套覆盖路径仍可写
        const unit = findUnit(pkg);
        unit.metrics.find(m => m.field_code === 'B3_REACT_TEMP').actual_value = 288;
        assertEq(findL3(pkg,'B3_REACT_TEMP').actual_value, 288, 'What-if 覆盖仍走 layer3...metrics[].actual_value');
      });

      await t('SB3-4 ML 契约：顶层键集仅新增 provenance_summary 一个旁路块', () => {
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertEq(JSON.stringify(Object.keys(pkg)),
          JSON.stringify(['task_summary','layer1_static','layer2_raw_material','layer3_process_dynamic',
            'layer4_intermediate','layer5_product_quality','layer6_constraint_boundary','events',
            'data_quality','lag_config','semantic_summary','causal_topology','provenance_summary']),
          '顶层键集：既有 12 键顺序不变 + 末尾新增 provenance_summary');
      });

      // ── ④ 生产模式缺来源阻断 ───────────────────────────────────────────────
      rtmB3.switchMode('PRODUCTION', { name: '测试' }, sb3db);

      await t('SB3-5 PRODUCTION 模式：仍有字段查不到来源 → 阻断式抛错并留审计', () => {
        let threw = false, msg = '';
        try { ctxB3.buildSixLayerPack({ database: sb3db }); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN' && e.rule === 'B-03'; msg = e.message; }
        assert(threw, `生产模式缺来源必须抛 RUNTIME_MODE_FORBIDDEN(B-03)，实得：${msg}`);
        assert(/来源|血缘/.test(msg), '错误消息应为可上屏的中文人话');
        assertGt(
          sb3db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_PROVENANCE_MISSING_BLOCKED'").get().n,
          0, '阻断必须留审计痕迹');
      });

      await t('SB3-6 PRODUCTION 模式：全字段补齐来源后放行，provenance 全部非 Unknown', () => {
        for (const fc of b3UnknownFields) {
          if (fc === 'B3_REACT_TEMP') continue; // 已有血缘
          dpRepoB3.recordDataPoint(sb3db, 'task', 'sb3-task', {
            value: 1, unit: null, timestamp: '2026-07-25T09:00:00.000Z',
            sourceSystem: 'HISTORIAN_EXPORT', valueKind: 'OBSERVED', acquisitionSource: 'FILE',
            verificationStatus: 'VERIFIED', qualityGrade: 'A', transformationHistory: [], version: 1,
            ...sb3FileEvidence,
          }, fc);
        }
        const pkg = ctxB3.buildSixLayerPack({ database: sb3db });
        assertNotNull(pkg, '来源补齐后生产模式应放行');
        assertEq(pkg.provenance_summary.runtime_mode, 'PRODUCTION');
        assertEq(pkg.provenance_summary.unknown_fields.length, 0, '不应再有未知来源字段');
        assertEq(pkg.provenance_summary.with_provenance, pkg.provenance_summary.total_slots, '全部字段槽位均有来源');
        for (const m of [findL2(pkg,'B3_RAW_PURITY'), findL3(pkg,'B3_REACT_TEMP'),
                         findL4(pkg,'B3_INTER_CONV'), findL5(pkg,'B3_PROD_GRADE')]) {
          assertEq(m.provenance.is_unknown, false, '生产模式放行时不得存在 Unknown 来源');
          assert(m.provenance.quality_grade !== 'BLOCKED', '放行字段不得为 BLOCKED 等级');
        }
      });

      await t('SB3-7 复用 B1 枚举与 A1 拦截口（不得另造一套枚举/错误类型）', () => {
        const src = fs.readFileSync(path.join(R, 'src/services/task-context-builder.ts'), 'utf8');
        assert(/from '\.\/industrial-data-point'/.test(src), '四正交维度类型必须来自 B1 industrial-data-point');
        assert(/RuntimeModeViolationError/.test(src) && /getActiveMode/.test(src), '必须复用 A1 运行模式拦截口');
        assert(!/VALUE_KINDS\s*=|QUALITY_GRADES\s*=/.test(src), '不得在构建器内另造枚举常量');
      });

      try { sb3db.close(); } catch (_) {}
    }
  }

  // ══ SO1B · V6.0 O1b 外发路径来源白名单（与 O1 共用外发契约段）═══════════════
}

module.exports = { run };

