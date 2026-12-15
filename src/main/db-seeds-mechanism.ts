import Database from 'better-sqlite3';

type Ast = Record<string, unknown>;
type Preset = { name: string; description: string; expr: Ast; labels: Record<string, string>; deviation: number };

const f = (code: string): Ast => ({ t: 'field', code });
const c = (v: number): Ast => ({ t: 'const', v });
const bin = (op: string, l: Ast, r: Ast): Ast => ({ t: 'bin', op, l, r });
const fn = (name: string, args: Ast[]): Ast => ({ t: 'fn', name, args });

const PRESETS: Preset[] = [
  { name: '单位体积功率 P/V 恒定', description: '单位体积功率保持；适用于相近流变与搅拌型式。', expr: bin('/', f('$power'), f('$volume')), labels: { '$power': '搅拌功率(kW)', '$volume': '有效体积(m³)' }, deviation: 20 },
  { name: '搅拌雷诺数保持', description: '搅拌雷诺数保持；适用于几何相似的搅拌系统。', expr: bin('/', bin('*', bin('*', f('$density'), f('$rpm')), fn('pow', [f('$impeller_d'), c(2)])), f('$viscosity')), labels: { '$density': '密度', '$rpm': '转速(1/s)', '$impeller_d': '桨径(m)', '$viscosity': '粘度(Pa·s)' }, deviation: 30 },
  { name: '叶端速度恒定', description: '叶端速度 πND 保持；适用于剪切敏感体系。', expr: bin('*', bin('*', c(3.14159265), f('$rpm')), f('$impeller_d')), labels: { '$rpm': '转速(1/s)', '$impeller_d': '桨径(m)' }, deviation: 15 },
  { name: '传热比表面积 A/V', description: '传热面积/体积保持；放大时应关注传热瓶颈。', expr: bin('/', f('$heat_area'), f('$volume')), labels: { '$heat_area': '传热面积(m²)', '$volume': '有效体积(m³)' }, deviation: 50 },
  { name: '停留时间恒定', description: '停留时间保持。', expr: bin('/', f('$volume'), f('$flow_rate')), labels: { '$volume': '有效体积(m³)', '$flow_rate': '进料体积流量(m³/h)' }, deviation: 10 },
  { name: 'Arrhenius 温度敏感性', description: 'Arrhenius 温度敏感性；活化能 50000 J/mol 为默认值，请按体系修改活化能。', expr: fn('exp', [bin('/', c(-50000), bin('*', c(8.314), f('$temp_k')))]), labels: { '$temp_k': '反应绝对温度(K)' }, deviation: 20 },
  { name: '弗劳德数保持', description: '弗劳德数保持；适用于自由液面与涡流相似性判断。', expr: bin('/', bin('*', fn('pow', [f('$rpm'), c(2)]), f('$impeller_d')), c(9.81)), labels: { '$rpm': '转速(1/s)', '$impeller_d': '桨径(m)' }, deviation: 20 },
];

// Physical input contract for the shipped ASTs; names and legacy field-code
// bindings are unchanged. A missing entry is not a guessed default unit.
const BUILTIN_SLOT_UNITS: Record<string, Readonly<Record<string, string>>> = {
  '单位体积功率 P/V 恒定': { '$power': 'kW', '$volume': 'm³' },
  '搅拌雷诺数保持': { '$rpm': '1/s', '$impeller_d': 'm', '$viscosity': 'Pa·s' },
  '叶端速度恒定': { '$rpm': '1/s', '$impeller_d': 'm' },
  '传热比表面积 A/V': { '$heat_area': 'm²', '$volume': 'm³' },
  '停留时间恒定': { '$volume': 'm³', '$flow_rate': 'm³/h' },
  'Arrhenius 温度敏感性': { '$temp_k': 'K' },
  '弗劳德数保持': { '$rpm': '1/s', '$impeller_d': 'm' },
};
export function builtinMechanismSlotUnit(name: string, slot: string): string | undefined {
  return BUILTIN_SLOT_UNITS[name]?.[slot];
}

/** V5.4 M3：只补缺，不覆盖用户对内置行作出的阈值或启停修改。 */
export function seedBuiltinMechanismCorrelations(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM mechanism_correlations WHERE name=? AND builtin=1 AND pack_id='builtin' LIMIT 1");
  const insert = db.prepare(`INSERT INTO mechanism_correlations
    (name, description, expr_json, placeholder_labels_json, criterion_type, deviation_pct, severity, builtin, pack_id, enabled)
    VALUES (?, ?, ?, ?, 'ratio', ?, 'soft', 1, 'builtin', 0)`);
  const tx = db.transaction(() => {
    for (const row of PRESETS) {
      if (!exists.get(row.name)) insert.run(row.name, row.description, JSON.stringify(row.expr), JSON.stringify(row.labels), row.deviation);
    }
  });
  tx();
}

/** reset 只还原出厂内置包，不触碰用户自建行。 */
export function resetBuiltinMechanismCorrelations(db: Database.Database): number {
  db.prepare("DELETE FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin'").run();
  seedBuiltinMechanismCorrelations(db);
  return PRESETS.length;
}
