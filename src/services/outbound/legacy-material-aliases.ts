import type Database from 'better-sqlite3';

/** 与既有 MAT_n 文本脱敏使用同一份稳定清单，避免回程猜测。 */
export function legacyMaterialAliases(db: Database.Database, taskId: number): Array<{name:string;alias:string}> {
  const names = new Set<string>();
  for (const sql of [
    'SELECT material_type_name AS n FROM task_raw_materials WHERE task_id = ?',
    'SELECT product_name AS n FROM cp_graph_product_defs WHERE is_active = 1',
  ]) {
    const rows=db.prepare(sql).all(...(sql.includes('task_id')?[taskId]:[])) as Array<{n:string}>;
    rows.forEach(row=>{const name=(row.n||'').trim();if(name.length>=3)names.add(name);});
  }
  return [...names].sort((a,b)=>b.length-a.length).map((name,index)=>({name,alias:'MAT_'+(index+1)}));
}

export function assertNoOutboundAliases(value: unknown): void {
  const text=JSON.stringify(value);
  if (/(?:MAT_\d+|FIELD_[A-F0-9]{8,}|F_[A-F0-9]{8,}|PROC_[A-F0-9]{8,}|Node_[A-F0-9]{4,}|Fluid_[A-Za-z0-9]+|产品_\d+)/i.test(text))
    throw new Error('经验仍含未还原的出境代号，请先核对原任务建议后再保存。');
}
