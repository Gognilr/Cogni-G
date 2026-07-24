/**
 * 数据工厂 · stage ⑥ Emitters（V6.0 DF1）
 *
 * 纯格式化，零业务逻辑。产出**标准离线文件**，从系统正门（导入流水线）喂入：
 *   dcs/*.csv          分钟级宽表（时间戳 + 位号列），列名=位号台账 tag 命名
 *   handover/01…10.xlsx 交接模板包 10 张（复用模板包表头规范）
 *   lab/03,07.xlsx     化验长表（=handover 同名，供 LIMS 适配器路径）
 *   price/10.xlsx      价格表
 *
 * xlsx 用仓内既有 SheetJS（package.json 依赖 xlsx@0.18）；实测其 buffer 输出**逐字节确定**，
 * 满足 DF3 哈希固定前提。CSV 带 UTF-8 BOM。
 */

import * as XLSX from 'xlsx';
import type { Scenario, TopologyModel } from './model';
import { fmtDate, fmtMinute, type PipelineResult } from './pipeline';

export interface EmittedFile {
  /** 相对 out/<dataset_id>/ 的路径 */
  rel: string;
  content: Buffer;
}

const REGISTER_ROW = ['整理人：', '数据工厂', '整理日期：', '', '数据覆盖起：', '', '数据覆盖止：', ''];
const INSTRUCTION = '本文件由工智策数据工厂（合成数据）生成，仅供软件可靠性测试；非真实生产数据。表头带 * 的列为必填列，一行一条记录。';

/** 构建一张交接模板 sheet（title/register/instruction/header/data 四段布局，对齐模板包规范）。 */
function buildTemplateBook(title: string, header: string[], rows: (string | number)[][], coverFrom: string, coverTo: string): Buffer {
  const reg = [...REGISTER_ROW];
  reg[3] = coverFrom; // 整理日期借用覆盖起（合成场景无独立整理日）
  reg[5] = coverFrom;
  reg[7] = coverTo;
  const aoa: (string | number)[][] = [[title], reg, [INSTRUCTION], header, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '填报数据');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// ─── DCS 宽表 CSV ────────────────────────────────────────────────────────────

/** 全部位号合并到一张宽表 CSV（时间戳列 + 每位号一列），供历史数据导入宽表布局。 */
export function emitDcsCsv(pipeline: PipelineResult): EmittedFile[] {
  if (pipeline.dcs.length === 0) return [];
  const tags = pipeline.dcs.map((s) => s.tag);
  // 以第一条序列的时间轴为主轴（各序列同轴，因同一 cycle/interval 生成）
  const ts = pipeline.dcs[0].points.map((p) => p.ts);
  const valueMaps = pipeline.dcs.map((s) => new Map(s.points.map((p) => [p.ts, p.value])));
  const lines: string[] = [];
  lines.push(['时间戳', ...tags].join(','));
  for (const t of ts) {
    const row = [fmtMinute(t)];
    for (const vm of valueMaps) {
      const v = vm.get(t);
      row.push(v === undefined ? '' : String(v));
    }
    lines.push(row.join(','));
  }
  const csv = '﻿' + lines.join('\r\n') + '\r\n';
  return [{ rel: 'dcs/DCS历史数据.csv', content: Buffer.from(csv, 'utf8') }];
}

// ─── 交接模板包 10 张 ───────────────────────────────────────────────────────

export function emitHandover(
  scenario: Scenario,
  topo: TopologyModel,
  pipeline: PipelineResult,
  coverFrom: string,
  coverTo: string,
): { handover: EmittedFile[]; lab: EmittedFile[]; price: EmittedFile[] } {
  const T = (title: string, header: string[], rows: (string | number)[][]): Buffer =>
    buildTemplateBook(title, header, rows, coverFrom, coverTo);

  // 01 位号台账
  const t01 = T('数据工厂 ｜ 位号台账（DCS 测点清单）',
    ['位号Tag*', '中文描述*', '所属装置/单元', '测点类型*', '单位*', '量程下限', '量程上限', '仪表精度(±)*', '检定有效期至', '备注'],
    scenario.dcs.tags.map((tag) => {
      const f = topo.fields.get(tag.field_code);
      return [tag.tag, f?.field_name ?? tag.field_code, '', f?.standard_field_type ?? '', f?.unit ?? '', '', '', f?.precision_abs ?? '', '', tag.field_code];
    }));

  // 02 原料采购批次台账
  const t02 = T('数据工厂 ｜ 原料采购批次台账',
    ['采购批次号*', '原料名称*', '供应商编码*', '到货日期*', '数量*', '数量单位*', '进罐号*', '随行质检单号', '备注'],
    pipeline.lots.map((l) => [l.lot_id, l.material_name, l.supplier, fmtDate(l.arrivalMs), l.size_t, 't', scenario.materials.blend.tank_node, `QC-${l.lot_id}`, '']));

  // 03 原料化验记录（长表）
  const assayHeader = ['化验单号*', '采购批次号*', '采样日期*', '化验完成日期', '化验项目*', '检测值*', '单位*', '检测方法标准号*', '方法再现性(±)', '审核状态*', '化验员', '备注'];
  const assayRows: (string | number)[][] = [];
  let labSeq = 0;
  for (const l of pipeline.lots) {
    for (const code of Object.keys(l.assay).sort()) {
      labSeq++;
      const f = topo.fields.get(code);
      const method = scenario.lab.methods[code];
      assayRows.push([`LAB-A-${String(labSeq).padStart(5, '0')}`, l.lot_id, fmtDate(l.arrivalMs), fmtDate(l.arrivalMs + 86400000), f?.field_name ?? code, l.assay[code], f?.unit ?? '', method?.method_no ?? '内控方法', method?.precision ?? (f?.precision_abs ?? ''), '已审核', 'L01', code]);
    }
  }
  const t03 = T('数据工厂 ｜ 原料化验记录（一行一个化验项目）', assayHeader, assayRows);

  // 04 掺混记录（长表，一行一个组分）
  const t04 = T('数据工厂 ｜ 掺混记录（一行一个组分）',
    ['掺混批次号*', '掺混日期*', '组分采购批次号*', '组分数量*', '单位*', '掺混比例(%)', '目标罐号*', '备注'],
    pipeline.blends.flatMap((b) => b.component_lot_ids.map((lid) => {
      const share = Math.round((100 / b.component_lot_ids.length) * 100) / 100;
      return [b.blend_id, fmtDate(b.dateMs), lid, Math.round((b.size_t / b.component_lot_ids.length) * 1000) / 1000, 't', share, b.tank_node, ''];
    })));

  // 05 切塔时间表（生产周期记录）
  const cycNode = 'C-01';
  const t05 = T('数据工厂 ｜ 生产周期记录（切换时间表）',
    ['塔号*', '周期序号*', '周期类型*', '开始时间*', '结束时间*', '对应掺混批次号', '备注'],
    pipeline.cycles.map((c) => {
      const feed = pipeline.feeds.find((f) => f.cycle_id === c.cycle_id);
      return [cycNode, c.index, '生产', fmtMinute(c.startMs), fmtMinute(c.endMs), feed?.blend_id ?? '', c.shift];
    }));

  // 06 批号对应表
  const corrRows: (string | number)[][] = [];
  for (const r of pipeline.results) {
    const cyc = pipeline.cycles.find((c) => c.cycle_id === r.cycle_id)!;
    const green = r.streams.find((s) => s.batch_type === '生焦' && s.product_batch_id);
    const calc = r.streams.find((s) => s.batch_type === '煅后焦' && s.product_batch_id);
    const anyProd = r.streams.find((s) => s.is_product && s.product_batch_id);
    corrRows.push([
      green?.product_batch_id ?? anyProd?.product_batch_id ?? '', cycNode, cyc.index,
      calc?.product_batch_id ?? '', calc ? 'K-01' : '', calc ? fmtMinute(cyc.endMs) : '', calc ? fmtMinute(cyc.endMs + 6 * 3600000) : '',
      calc?.product_batch_id ?? anyProd?.product_batch_id ?? '', scenario.materials.grade, 'W01', '',
    ]);
  }
  const t06 = T('数据工厂 ｜ 批号对应表', ['生焦批号*', '塔号*', '周期序号*', '煅烧批号', '煅烧炉号', '煅烧开始时间', '煅烧结束时间', '最终产品批号', '产品牌号', '对应关系确认人*', '备注'], corrRows);

  // 07 产品化验记录（长表）
  const prodHeader = ['化验单号*', '批号*', '批号类型*', '采样时间*', '化验完成时间', '化验项目*', '检测值*', '单位*', '检测方法标准号*', '审核状态*', '化验员', '备注'];
  const prodRows: (string | number)[][] = [];
  let plabSeq = 0;
  const baseLagMs = Math.max(0, scenario.lab.sampling_lag_hours.mean) * 3600000;
  const lagOverrides = pipeline.lab_lag_overrides; // DF2 时滞抖动覆盖；undefined 时退回常量（旧场景字节一致）
  for (const r of pipeline.results) {
    const cyc = pipeline.cycles.find((c) => c.cycle_id === r.cycle_id)!;
    for (const s of r.streams) {
      if (!s.is_product || !s.product_batch_id) continue;
      const lagMs = lagOverrides && lagOverrides[s.product_batch_id] !== undefined ? lagOverrides[s.product_batch_id] : baseLagMs;
      for (const code of Object.keys(s.qualities).sort()) {
        plabSeq++;
        const f = topo.fields.get(code);
        const method = scenario.lab.methods[code];
        prodRows.push([`LAB-P-${String(plabSeq).padStart(5, '0')}`, s.product_batch_id, s.batch_type ?? '产品', fmtMinute(cyc.endMs), fmtMinute(cyc.endMs + lagMs), f?.field_name ?? code, s.qualities[code], f?.unit ?? '', method?.method_no ?? '内控方法', '已审核', 'L05', code]);
      }
    }
  }
  const t07 = T('数据工厂 ｜ 产品化验记录（一行一个化验项目）', prodHeader, prodRows);

  // 08 产量与收率记录
  const yieldRows: (string | number)[][] = [];
  for (const r of pipeline.results) {
    const cyc = pipeline.cycles.find((c) => c.cycle_id === r.cycle_id)!;
    yieldRows.push([fmtDate(cyc.startMs), fmtDate(cyc.endMs), '批次', r.feed_id, '进料量', r.M_in, 't', '计量表', r.regime_name]);
    for (const s of r.streams) {
      if (!s.is_product) continue;
      yieldRows.push([fmtDate(cyc.startMs), fmtDate(cyc.endMs), '批次', s.product_batch_id ?? '', `${s.name}产量`, s.mass_t, 't', '计量表', `收率${(s.yield_fraction * 100).toFixed(2)}%`]);
    }
  }
  const t08 = T('数据工厂 ｜ 产量与收率记录', ['统计期间起*', '统计期间止*', '统计口径*', '关联批号', '项目*', '数量*', '单位*', '数据来源*', '备注'], yieldRows);

  // 09 能源消耗记录（按周期合成燃料气消耗 ∝ 进料量）
  const energyRows: (string | number)[][] = pipeline.results.map((r) => {
    const cyc = pipeline.cycles.find((c) => c.cycle_id === r.cycle_id)!;
    const fuel = Math.round(r.M_in * 12 * 100) / 100; // 12 Nm³/t 名义单耗
    return [fmtDate(cyc.startMs), fmtDate(cyc.endMs), '燃料气', fuel, 'km³(标)', 35.5, 'MJ/m³', '装置独立计量', '', r.feed_id];
  });
  const t09 = T('数据工厂 ｜ 能源消耗记录', ['统计期间起*', '统计期间止*', '能源介质*', '消耗量*', '单位*', '热值', '热值单位', '计量方式*', '分摊规则说明', '备注'], energyRows);

  // 10 价格表
  const t10 = T('数据工厂 ｜ 价格表（价格快照，非财务账）',
    ['品名*', '品类*', '单价*', '计价单位*', '生效日期起*', '生效日期止*', '价格性质*', '备注'],
    scenario.economics.prices.map((p) => [p.name, p.category, p.price, p.unit, fmtDate(epochPlusDays(scenario, p.from_day)), fmtDate(epochPlusDays(scenario, p.to_day)), p.kind, p.note ?? '']));

  const handover: EmittedFile[] = [
    { rel: 'handover/01_位号台账.xlsx', content: t01 },
    { rel: 'handover/02_原料采购批次台账.xlsx', content: t02 },
    { rel: 'handover/03_原料化验记录.xlsx', content: t03 },
    { rel: 'handover/04_掺混记录.xlsx', content: t04 },
    { rel: 'handover/05_生产周期时间表.xlsx', content: t05 },
    { rel: 'handover/06_批号对应表.xlsx', content: t06 },
    { rel: 'handover/07_产品化验记录.xlsx', content: t07 },
    { rel: 'handover/08_产量与收率记录.xlsx', content: t08 },
    { rel: 'handover/09_能源消耗记录.xlsx', content: t09 },
    { rel: 'handover/10_价格表.xlsx', content: t10 },
  ];
  const lab: EmittedFile[] = [
    { rel: 'lab/03_原料化验记录.xlsx', content: t03 },
    { rel: 'lab/07_产品化验记录.xlsx', content: t07 },
  ];
  const price: EmittedFile[] = [{ rel: 'price/10_价格表.xlsx', content: t10 }];
  return { handover, lab, price };
}

function epochPlusDays(scenario: Scenario, day: number): number {
  const m = scenario.epoch.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return Date.UTC(2025, 0, 1) + day * 86400000;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) + day * 86400000;
}
