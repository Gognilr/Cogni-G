'use strict';

/** V6.3 Q1：V6.0 E1 量纲内核与 branded Quantity 性质领域。 */
async function run({
  R, testDir, path, fs, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SE1 · V6.0 E1 量纲内核（branded Quantity / 单位归一 / property-based 性质）');
  {
    let iq = null, iqs = null, fc = null;
    try { iq = require(path.join(R, 'dist/services/industrial-quantity')); } catch (_) {}
    try { iqs = require(path.join(R, 'dist/services/industrial-quantity-service')); } catch (_) {}
    try { fc = require('fast-check'); } catch (_) {}

    const se1Path = path.join(testDir, 'se1_quantity_fixture.db');
    try { fs.rmSync(se1Path, { force: true }); } catch (_) {}
    let se1db = null;
    if (iq && iqs) {
      try { se1db = dbMod.initDatabase(se1Path); }
      catch (e) { console.log(`${C.yellow}⚠ SE1 建库失败: ${e.message}${C.reset}`); }
    }

    if (!iq || !iqs || !se1db) { skip('SE1 依赖缺失（dist/industrial-quantity* 或建库失败）'); }
    else {
      const svc = iqs.industrialQuantityService;
      svc.clearCache();

      // 测试字段：压力（无 offset 族）/ 温度（有 offset）/ 温差 / 流量 / 质量 / 无量纲 / 无量纲登记缺失
      const mkF = (code, name, unit, type) => {
        se1db.prepare(
          `INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit, data_type, standard_field_type)
           VALUES (?, ?, ?, 'number', ?)`
        ).run(code, name, unit, type);
      };
      mkF('SE1_P_TOP', 'SE1塔顶压力', 'kPa', 'pressure');
      mkF('SE1_T_TOP', 'SE1塔顶温度', '℃', 'temperature');
      mkF('SE1_DT_TOP', 'SE1塔顶温差', '℃', 'temperature_delta');
      mkF('SE1_F_FEED', 'SE1进料流量', 't/h', 'flow');
      mkF('SE1_M_CAT', 'SE1催化剂用量', 't', 'catalyst_amount');
      mkF('SE1_YIELD', 'SE1收率', '%', 'yield_rate');
      mkF('SE1_NO_TYPE', 'SE1无标准类型字段', 'kPa', null);
      svc.clearCache();

      const relOk = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

      await t('SE1-1 DimensionKey 序列化/解析往返（含 DIMLESS / Θ1Δ / CUR）', () => {
        assertEq(iq.dimensionKey({ m: 1, l: -3 }), 'M1L-3', '密度量纲键');
        assertEq(iq.dimensionKey({}), 'DIMLESS', '全零指数应为 DIMLESS');
        assertEq(iq.dimensionKey({ theta: 1, delta: true }), 'Θ1Δ', '温差量纲键');
        assertEq(iq.dimensionKey({ cur: 1, m: -1 }), 'CUR1M-1', '单价量纲键（元/kg）');
        const e = iq.parseDimensionKey('M1L-1T-2');
        assertNotNull(e, '压力量纲应可解析');
        assertEq(`${e.m},${e.l},${e.t},${e.theta}`, '1,-1,-2,0', '压力指数');
        assertEq(iq.parseDimensionKey('NOT_A_DIM'), null, '非法量纲键应返回 null');
        assertEq(iq.isDeltaDim('Θ1Δ'), true, 'Θ1Δ 应被识别为温差量纲');
      });

      await t('SE1-2 fromField：构造即归一到 base 单位（kPa→Pa / t/h→kg/h / K→℃）', () => {
        const p = svc.fromField('SE1_P_TOP', 120, null, se1db);
        assertEq(p.dim, 'M1L-1T-2', '压力量纲');
        assertEq(p.baseUnit, 'pa', '压力 base 单位');
        assert(relOk(p.value, 120000, 1e-12), `120 kPa 应归一为 120000 Pa，实为 ${p.value}`);
        const f = svc.fromField('SE1_F_FEED', 2, null, se1db);
        assertEq(f.dim, 'M1T-1', '质量流量量纲');
        assert(relOk(f.value, 2000, 1e-12), '2 t/h 应归一为 2000 kg/h');
        const tk = svc.fromField('SE1_T_TOP', 373.15, 'K', se1db);
        assertEq(tk.dim, 'Θ1', '绝对温度量纲');
        assert(relOk(tk.value, 100, 1e-9), `373.15 K 应归一为 100 ℃，实为 ${tk.value}`);
      });

      await t('SE1-3 fromField：量纲未登记 → DimensionError(UNREGISTERED_DIMENSION)（不静默降级）', () => {
        let err = null;
        try { svc.fromField('SE1_NO_TYPE', 1, null, se1db); } catch (e) { err = e; }
        assertNotNull(err, '无 standard_field_type 的字段应抛错');
        assertEq(err.code, 'UNREGISTERED_DIMENSION', `错误码应为 UNREGISTERED_DIMENSION，实为 ${err.code}`);
        let err2 = null;
        try { svc.fromField('SE1_NOT_EXIST_AT_ALL', 1, null, se1db); } catch (e) { err2 = e; }
        assertEq(err2 && err2.code, 'UNREGISTERED_DIMENSION', '字典无此字段同样应阻断');
        assertEq(svc.dimensionOfField('SE1_NO_TYPE', se1db), null, 'dimensionOfField 未知量纲应返回 null');
        assertEq(svc.dimensionOfField('SE1_YIELD', se1db), 'DIMLESS', '收率应为纯无量纲');
      });

      if (!fc) { skip('SE1-4~7 property-based（fast-check 未安装）'); }
      else {
        await t('SE1-4 性质①往返恒等：toDisplay(fromField(v,u),u) ≈ v（无 offset 族，相对误差<1e-12）', () => {
          const units = ['pa', 'kpa', 'mpa', 'bar', 'psi', 'atm'];
          fc.assert(fc.property(
            fc.constantFrom.apply(fc, units),
            fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
            (u, v) => {
              const q = svc.fromField('SE1_P_TOP', v, u, se1db);
              const back = svc.toDisplay(q, u, se1db);
              return relOk(back.value, v, 1e-12);
            }
          ), { numRuns: 200 });
          // 带 offset 的温度族单独走绝对误差口径（℃/K/°F 往返含相消）
          fc.assert(fc.property(
            fc.constantFrom('c', 'k', 'f'),
            fc.double({ min: -500, max: 2000, noNaN: true, noDefaultInfinity: true }),
            (u, v) => {
              const q = svc.fromField('SE1_T_TOP', v, u, se1db);
              return relOk(svc.toDisplay(q, u, se1db).value, v, 1e-9);
            }
          ), { numRuns: 200 });
        });

        await t('SE1-5 性质②路径无关：u1→base→u2 与 u1→u3→u2 结果一致', () => {
          const units = ['pa', 'kpa', 'mpa', 'bar', 'psi', 'atm'];
          const pick = fc.constantFrom.apply(fc, units);
          fc.assert(fc.property(
            pick, pick, pick,
            fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
            (u1, u2, u3, v) => {
              const direct = svc.toDisplay(svc.fromField('SE1_P_TOP', v, u1, se1db), u2, se1db).value;
              const viaU3 = svc.toDisplay(svc.fromField('SE1_P_TOP', v, u1, se1db), u3, se1db).value;
              const hop = svc.toDisplay(svc.fromField('SE1_P_TOP', viaU3, u3, se1db), u2, se1db).value;
              return relOk(direct, hop, 1e-10);
            }
          ), { numRuns: 200 });
        });

        await t('SE1-6 性质③跨量纲必抛：add/sub/cmp 对不同 dim 恒抛 DimensionError（含伪造 dim 注入）', () => {
          const dims = ['M1L-1T-2', 'M1T-1', 'Θ1', 'DIMLESS', 'CUR1', 'M1'];
          const pick = fc.constantFrom.apply(fc, dims);
          fc.assert(fc.property(
            pick, pick,
            fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true }),
            fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true }),
            (d1, d2, v1, v2) => {
              if (d1 === d2) return true;
              // 伪造 dim（模拟 as 强转注入）也必须被运行期拦下
              const a = iq.makeQuantity(v1, 'u1', d1);
              const b = iq.makeQuantity(v2, 'u2', d2);
              for (const fn of [iq.add, iq.sub, iq.cmp]) {
                let caught = null;
                try { fn(a, b); } catch (e) { caught = e; }
                if (!caught || caught.name !== 'DimensionError') return false;
              }
              return true;
            }
          ), { numRuns: 300 });
        });

        await t('SE1-7 性质⑤乘除指数代数：mul/div 量纲与手算一致，DIMLESS 是乘法单位元', () => {
          const exp = () => fc.record({
            m: fc.integer({ min: -3, max: 3 }),
            l: fc.integer({ min: -3, max: 3 }),
            t: fc.integer({ min: -3, max: 3 }),
            theta: fc.integer({ min: -2, max: 2 }),
          });
          fc.assert(fc.property(exp(), exp(), (ea, eb) => {
            const a = iq.makeQuantity(2, 'ua', iq.dimensionKey(ea));
            const b = iq.makeQuantity(3, 'ub', iq.dimensionKey(eb));
            const m = iq.mul(a, b), d = iq.div(a, b);
            const expectM = iq.dimensionKey({ m: ea.m + eb.m, l: ea.l + eb.l, t: ea.t + eb.t, theta: ea.theta + eb.theta });
            const expectD = iq.dimensionKey({ m: ea.m - eb.m, l: ea.l - eb.l, t: ea.t - eb.t, theta: ea.theta - eb.theta });
            return m.dim === expectM && d.dim === expectD
              && iq.mul(a, iq.dimensionless(1)).dim === a.dim
              && iq.mul(a, iq.dimensionless(1)).value === a.value;
          }), { numRuns: 300 });
        });
      }

      await t('SE1-8 性质④温差铁律：sub(T1,T2)→Θ1Δ、add(T,ΔT)→Θ1，℃/K 下温差数值相等', () => {
        const t1 = svc.fromField('SE1_T_TOP', 120, 'c', se1db);
        const t2 = svc.fromField('SE1_T_TOP', 80, 'c', se1db);
        const d = iq.sub(t1, t2);
        assertEq(d.dim, 'Θ1Δ', 'sub(T1,T2) 应产出温差量纲');
        assert(relOk(d.value, 40, 1e-9), `温差应为 40，实为 ${d.value}`);
        const t3 = iq.add(t1, d);
        assertEq(t3.dim, 'Θ1', 'add(T,ΔT) 应仍是绝对温度');
        assert(relOk(t3.value, 160, 1e-9), 'T+ΔT 数值');
        // offset 不参与温差换算：10 K 的温差 = 10 ℃ 的温差
        const dK = svc.fromField('SE1_DT_TOP', 10, 'K', se1db);
        const dC = svc.fromField('SE1_DT_TOP', 10, 'c', se1db);
        assertEq(dK.dim, 'Θ1Δ', '温差字段量纲应为 Θ1Δ');
        assert(relOk(dK.value, dC.value, 1e-12), `℃/K 温差应数值相等：${dK.value} vs ${dC.value}`);
        assert(relOk(svc.toDisplay(dK, 'k', se1db).value, 10, 1e-12), '温差出口换算亦不套 offset');
      });

      await t('SE1-9 运行期兜底：add(T1,T2) / 裸 number / NaN 一律抛 DimensionError', () => {
        const t1 = iq.temperature(120), t2 = iq.temperature(80);
        let e1 = null; try { iq.add(t1, t2); } catch (e) { e1 = e; }
        assertEq(e1 && e1.code, 'DIMENSION_MISMATCH', '两个绝对温度相加应运行期阻断');
        let e2 = null; try { iq.add(t1, 5); } catch (e) { e2 = e; }
        assertEq(e2 && e2.code, 'NOT_A_QUANTITY', '裸 number 禁入运算');
        let e3 = null; try { iq.makeQuantity(NaN, 'kg', 'M1'); } catch (e) { e3 = e; }
        assertEq(e3 && e3.code, 'NON_FINITE_VALUE', 'NaN 禁入构造器');
        let e4 = null; try { iq.div(iq.dimensionless(1), iq.dimensionless(0)); } catch (e) { e4 = e; }
        assertEq(e4 && e4.code, 'NON_FINITE_VALUE', '除零应阻断');
      });

      await t('SE1-10 跨量纲出口换算必抛 CROSS_DIMENSION_CONVERSION（复用 unit_conversions 语义）', () => {
        const p = svc.fromField('SE1_P_TOP', 120, 'kpa', se1db);
        let err = null;
        try { svc.toDisplay(p, 'c', se1db); } catch (e) { err = e; }
        assertEq(err && err.code, 'CROSS_DIMENSION_CONVERSION', '把压力显示成 ℃ 必须抛错');
        let err2 = null;
        try { svc.toDisplay(p, 'no_such_unit', se1db); } catch (e) { err2 = e; }
        assertEq(err2 && err2.code, 'UNKNOWN_UNIT', '未登记单位应抛 UNKNOWN_UNIT');
        assertEq(svc.toDisplay(p, 'bar', se1db).unit, 'bar', '同族目标单位应可换算');
      });

      await t('SE1-11 CUR 伪量纲：数量×单价=CUR1、CUR±CUR 合法、CUR×CUR 阻断', () => {
        const m = svc.fromField('SE1_M_CAT', 2, 't', se1db);   // 2 t → 2000 kg（M1）
        assertEq(m.dim, 'M1', '催化剂用量应为质量量纲');
        const price = iq.makeQuantity(3, 'CNY/kg', 'CUR1M-1'); // 3 元/kg
        const line = iq.mul(m, price);
        assertEq(line.dim, 'CUR1', '数量×单价应得货币量纲');
        assert(relOk(line.value, 6000, 1e-12), `2000kg × 3元/kg = 6000，实为 ${line.value}`);
        assertEq(line.derived, true, 'mul 结果应标记 derived（落库前须 assertDim）');
        const total = iq.add(iq.assertDim(line, 'CUR1'), iq.currency(400));
        assert(relOk(total.value, 6400, 1e-12), 'CUR+CUR 应合法');
        let err = null;
        try { iq.mul(line, iq.currency(2)); } catch (e) { err = e; }
        assertEq(err && err.code, 'CURRENCY_DEGREE', '货币二次幂应阻断');
      });

      await t('SE1-12 assertDim 是唯一窄化口：量纲不符抛错、通过后清除 derived 标记', () => {
        const m = iq.makeQuantity(2, 'kg', 'M1');
        const v = iq.makeQuantity(4, 'm3', 'L3');
        const rho = iq.div(m, v);
        assertEq(rho.dim, 'M1L-3', '质量/体积应得密度量纲');
        assertEq(rho.derived, true, 'div 结果应标记 derived');
        const checked = iq.assertDim(rho, 'M1L-3');
        assertEq(checked.derived, undefined, 'assertDim 通过后应清除 derived');
        let err = null;
        try { iq.assertDim(rho, 'M1T-1'); } catch (e) { err = e; }
        assertEq(err && err.code, 'DIMENSION_MISMATCH', 'assertDim 量纲不符必须抛错');
        assertEq(svc.isRegisteredDim('M1L-3', se1db), true, '密度量纲已在 field_type_dimensions 登记');
        assertEq(svc.isRegisteredDim('M1L-3T5', se1db), false, '臆造量纲不应被认为已登记');
      });

      await t('SE1-13 molarBridge：kg↔mol 双向桥（substance_molar_mass 单一事实源）', () => {
        const water = iq.makeQuantity(1.8015, 'kg', 'M1');
        const mol = svc.molarBridge(water, 'Water', se1db);
        assertEq(mol.dim, 'N1', '质量桥接后应为物质的量量纲');
        assertEq(mol.baseUnit, 'mol', 'base 单位应为 mol');
        assert(relOk(mol.value, 100, 1e-9), `1.8015 kg 水应约 100 mol，实为 ${mol.value}`);
        const back = svc.molarBridge(mol, 'Water', se1db);
        assertEq(back.dim, 'M1', '反向桥接应回到质量量纲');
        assert(relOk(back.value, 1.8015, 1e-9), '摩尔桥往返应恒等');
        let err = null;
        try { svc.molarBridge(water, 'SE1_NOT_A_SUBSTANCE', se1db); } catch (e) { err = e; }
        assertEq(err && err.code, 'UNKNOWN_SUBSTANCE', '无分子量物质应抛 UNKNOWN_SUBSTANCE');
      });

      await t('SE1-14 禁平行表：量纲内核只读既有四表，未新建任何元数据表', () => {
        const svcSrc = fs.readFileSync(path.join(R, 'src/services/industrial-quantity-service.ts'), 'utf8');
        assert(!/CREATE\s+TABLE/i.test(svcSrc), '量纲服务不得建表（全局裁定 5：禁平行元数据表）');
        assert(!/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(svcSrc), '量纲服务应为只读（无写库语句）');
        for (const tbl of ['field_dictionary', 'field_type_dimensions', 'unit_conversions', 'substance_molar_mass']) {
          assert(svcSrc.indexOf(tbl) > 0, `应复用既有表 ${tbl}`);
        }
        const pureSrc = fs.readFileSync(path.join(R, 'src/services/industrial-quantity.ts'), 'utf8');
        assert(!/from '\.\.\/(main|repositories)\//.test(pureSrc), '纯函数区不得依赖 DB 层');
      });

      await t('SE1-15 编译期性质固化文件在位（@ts-expect-error 守 add(T1,T2) 等编译不过）', () => {
        const capPath = path.join(R, 'src/services/industrial-quantity.compile-assertions.ts');
        assert(fs.existsSync(capPath), 'compile-assertions 文件应存在（编译期回潮告警器）');
        const cap = fs.readFileSync(capPath, 'utf8');
        const n = (cap.match(/@ts-expect-error/g) || []).length;
        assertGt(n, 6, `@ts-expect-error 条数应 >6，实为 ${n}`);
        assert(/add\(t1, t2\)/.test(cap), '必须固化「两个绝对温度不可相加」');
      });

      try { se1db.close(); } catch (_) {}
    }
  }

}

module.exports = { run };

