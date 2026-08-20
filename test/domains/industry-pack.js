'use strict';

/** S40 ?????????????????????? */
async function run(ctx) {
  const { path, testDir, dbMod, packSvc, section, t, skip, assert, assertEq } = ctx;

  section('S40 G0 行业包（内置针状焦包等价 / 导入导出 / 幂等）');
  if(!packSvc || !dbMod){ skip('packSvc/dbMod 未加载'); }
  else {
    const BP = packSvc.BUILTIN_NEEDLE_COKE_PACK;
    // 用独立的全新库做"空库导入针状焦包"等价性验收（不受前面测试段写入污染）
    let fdb=null;
    try{ fdb = dbMod.initDatabase(path.join(testDir,'g0_fresh.db')); }catch(e){ /* noop */ }
    const cnt = (tbl)=> (fdb.prepare('SELECT COUNT(*) AS n FROM '+tbl).get()).n;

    // 内置包条目数（单一事实来源）
    await t('S40-1 内置包 字段字典 30 / 字段分级 30', ()=>{ assertEq(BP.payload.field_dictionary.length,30); assertEq(BP.payload.field_classification.length,30); });
    await t('S40-2 内置包 区域 4 / 工段 8 / 产品 4 / 原料 2', ()=>{ assertEq(BP.payload.area_defs.length,4); assertEq(BP.payload.stage_defs.length,8); assertEq(BP.payload.product_defs.length,4); assertEq(BP.payload.raw_material_catalog.length,2); });
    await t('S40-3 内置包 物理极值 14 / 设备类目 8 / 周期类型 6 / 规则 24', ()=>{ assertEq(BP.payload.industrial_limits.length,14); assertEq(BP.payload.equipment_classes.length,8); assertEq(BP.payload.cycle_types.length,6); assertEq(BP.payload.constraint_rules.length,24); });

    // 验收①：空库导入针状焦包 == 现种子（seed 即 importBuiltinNeedleCokePack）
    await t('S40-4 验收① 新库字段字典 36（含六个演示数量字段） / 字段分级 30', ()=>{ assertEq(cnt('field_dictionary'),36); assertEq(cnt('field_classification'),30); });
    await t('S40-5 验收① 新库区域 4 / 工段 8 / 产品 4 / 原料 2', ()=>{ assertEq(cnt('cp_graph_area_defs'),4); assertEq(cnt('cp_graph_stage_defs'),8); assertEq(cnt('cp_graph_product_defs'),4); assertEq(cnt('raw_material_catalog'),2); });
    await t('S40-6 验收① 新库设备类目 31（8 包专用 + 23 平台通用）/ 物理极值 14 / 周期类型 13（6 行业包 + 7 平台通用）', ()=>{ assertEq(cnt('equipment_class_defs'),31); assertEq(cnt('industrial_limits'),14); assertEq(cnt('cycle_type_defs'),13); });
    await t('S40-7 验收① 约束规则 32（24 内置 + 8 通用，含燃爆/能量/速率）', ()=>assertEq(cnt('constraint_rules'),32));
    await t('S40-8 子表：原料检验指标 6 / 产品质量指标 10', ()=>{ assertEq(cnt('raw_material_catalog_metrics'),6); assertEq(cnt('cp_graph_product_metrics'),10); });

    // pack_id 溯源 + 关键派生值
    await t('S40-9 pack_id 标记 builtin-needle-coke', ()=>{ const r=fdb.prepare("SELECT pack_id FROM field_dictionary WHERE field_code='calcination_temp'").get(); assertEq(r.pack_id,'builtin-needle-coke'); });
    await t('S40-10 字段字典值正确（calcination_temp 1250–1450）', ()=>{ const r=fdb.prepare("SELECT safe_range_min,safe_range_max FROM field_dictionary WHERE field_code='calcination_temp'").get(); assertEq(r.safe_range_min,1250); assertEq(r.safe_range_max,1450); });
    await t('S40-11 字段分级 CTE=C 且禁止外发', ()=>{ const r=fdb.prepare("SELECT classification,external_send_allowed,restore_whitelist FROM field_classification WHERE field_code='prod_needle_coke_cte'").get(); assertEq(r.classification,'C'); assertEq(r.external_send_allowed,0); assertEq(r.restore_whitelist,0); });
    await t('S40-12 设备类目 furnace is_builtin=1', ()=>{ const r=fdb.prepare("SELECT is_builtin FROM equipment_class_defs WHERE class_code='furnace'").get(); assertEq(r.is_builtin,1); });
    await t('S40-13 领域提示词已写入 process_defs[needle_coke]（B4 按工艺隔离，不再写全局键）', ()=>{ const r=fdb.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='needle_coke'").get(); assert(r && r.prompt_domain_block && r.prompt_domain_block.indexOf('针状焦')>=0,'needle_coke 领域提示词应含针状焦'); });

    // 导出 + 序列化/解析/sha256
    let exported=null;
    await t('S40-14 exportPack 读取当前库（含六个演示数量字段）', ()=>{ exported=packSvc.exportPack(fdb,{pack_name:'测试导出'}); assertEq(exported.payload.field_dictionary.length,36); assertEq(exported.payload.cycle_types.length,6); assertEq(exported.payload.constraint_rules.length,32); });
    await t('S40-15 serialize→parse 往返 + sha256 校验', ()=>{ const txt=packSvc.serializePack(exported); const f=packSvc.parsePackFile(txt); assertEq(f.manifest.pack_name,'测试导出'); assertEq(f.payload.field_dictionary.length,36); });
    await t('S40-16 篡改 payload → parse 抛错（散列不匹配）', ()=>{ const obj=JSON.parse(packSvc.serializePack(exported)); obj.payload.field_dictionary.push({field_code:'__tamper__'}); let threw=false; try{ packSvc.parsePackFile(JSON.stringify(obj)); }catch(_){ threw=true; } assert(threw,'应因散列不匹配抛错'); });

    // 验收②：导出再导入幂等（skip 策略，已存在全部跳过）
    await t('S40-17 验收② 重导入内置包(skip)幂等无新增', ()=>{ const before=cnt('field_dictionary'); const res=packSvc.importPack(fdb,BP,{strategy:'skip',onlyIfEmpty:false,packId:'builtin-needle-coke'}); assert(res.ok,res.error||'import failed'); assertEq(cnt('field_dictionary'),before); assertEq((res.sections.field_dictionary||{}).inserted||0,0); });

    // 新包导入：新增条目 + 二次 skip 幂等 + pack_id 标记
    await t('S40-18 新包导入新增区域 + 二次 skip 幂等', ()=>{ const before=cnt('cp_graph_area_defs'); const tiny={manifest:{pack_id:'unit-test-pack',pack_name:'t',industry:'x',version:'1',created_by:'t',schema_version:1},payload:{area_defs:[{area_code:'ZZTEST',area_name:'测试区域',area_segment:9,sort_order:99}]}}; const r1=packSvc.importPack(fdb,tiny,{strategy:'skip',onlyIfEmpty:false,packId:'unit-test-pack'}); assert(r1.ok); assertEq(cnt('cp_graph_area_defs'),before+1); packSvc.importPack(fdb,tiny,{strategy:'skip',onlyIfEmpty:false}); assertEq(cnt('cp_graph_area_defs'),before+1); const row=fdb.prepare("SELECT pack_id FROM cp_graph_area_defs WHERE area_code='ZZTEST'").get(); assertEq(row.pack_id,'unit-test-pack'); });

    // overwrite 策略
    await t('S40-19 overwrite 策略更新同编码条目', ()=>{ const ov={manifest:{pack_id:'ov-pack',pack_name:'t',industry:'x',version:'1',created_by:'t',schema_version:1},payload:{area_defs:[{area_code:'ZZTEST',area_name:'测试区域改名',area_segment:9,sort_order:99}]}}; const res=packSvc.importPack(fdb,ov,{strategy:'overwrite',onlyIfEmpty:false,packId:'ov-pack'}); assert(res.ok); const row=fdb.prepare("SELECT area_name,pack_id FROM cp_graph_area_defs WHERE area_code='ZZTEST'").get(); assertEq(row.area_name,'测试区域改名'); assertEq(row.pack_id,'ov-pack'); });

    // ── 针状焦约束「后补」存量库幂等补写（backfillNeedleCokeConstraintRules）──────
    const BACKFILL_CODES = ['RULE-SAFETY-DC102-PRESSURE','RULE-SAFETY-DC103-PRESSURE','RULE-LIMIT-DENSITY-20','RULE-LIMIT-RECYCLE-RATIO','RULE-RAWMAT-FCC-ASH','RULE-LIMIT-GREEN-COKE-VOLATILE','RULE-LIMIT-NEEDLE-COKE-SULFUR'];
    const cntCodeIn = (codes)=>{ const qs=codes.map(()=>'?').join(','); return fdb.prepare(`SELECT COUNT(*) AS n FROM constraint_rules WHERE rule_code IN (${qs})`).get(...codes).n; };
    await t('S40-20 模拟存量库：删 7 条后补规则 → backfill 全部补回（按 rule_code 幂等）', ()=>{
      const qs=BACKFILL_CODES.map(()=>'?').join(',');
      fdb.prepare(`DELETE FROM constraint_rules WHERE rule_code IN (${qs})`).run(...BACKFILL_CODES);
      assertEq(cntCodeIn(BACKFILL_CODES),0);
      dbMod.backfillNeedleCokeConstraintRules(fdb);
      assertEq(cntCodeIn(BACKFILL_CODES),7);
      // pack_id 溯源 + 合法 rule_type（非 quality_constraint）
      const r=fdb.prepare("SELECT pack_id,rule_type FROM constraint_rules WHERE rule_code='RULE-SAFETY-DC102-PRESSURE'").get();
      assertEq(r.pack_id,'builtin-needle-coke'); assertEq(r.rule_type,'safety_boundary');
    });
    await t('S40-21 backfill 二次执行幂等（不重复插入）', ()=>{ const before=cnt('constraint_rules'); dbMod.backfillNeedleCokeConstraintRules(fdb); assertEq(cnt('constraint_rules'),before); assertEq(cntCodeIn(BACKFILL_CODES),7); });
    await t('S40-22 护栏：信标规则缺失（针状焦包已删）→ 不复活 7 条', ()=>{
      const qs=BACKFILL_CODES.map(()=>'?').join(',');
      fdb.prepare(`DELETE FROM constraint_rules WHERE rule_code IN (${qs})`).run(...BACKFILL_CODES);
      fdb.prepare("DELETE FROM constraint_rules WHERE rule_code='RULE-SAFETY-CALC-TEMP'").run();
      dbMod.backfillNeedleCokeConstraintRules(fdb);
      assertEq(cntCodeIn(BACKFILL_CODES),0); // 信标不在 → 不补写
    });

    try{ if(fdb) fdb.close(); }catch(_){}
  }

}

module.exports = { run };
