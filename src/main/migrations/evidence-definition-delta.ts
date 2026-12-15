import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';
import { verifyV125EvidenceDefinitionGate } from './v125';

// W5-1 / Q203：只补 constraint_set.v3 新增的三类输入。沿用 v125 的 epoch、
// 依赖闭包及失效日志；这里不改历史正文，不再实现一条状态更新链。
const sources = {
  expression_rules: 'id name process_code expr_json severity enabled',
  mechanism_correlations: 'id name process_code expr_json binding_json placeholder_labels_json '
    + 'criterion_type deviation_pct range_lo range_hi severity builtin pack_id enabled',
  field_dictionary: 'field_code process_code unit standard_field_type safe_range_min safe_range_max constraint_type',
} as const;
type Source = keyof typeof sources;
type Image = 'OLD' | 'NEW';
const operations = ['INSERT', 'UPDATE', 'DELETE'] as const;

// computeConstraintSetContent 对规则用 JS String.trim()（空白即全局），
// 而字段只接受同工艺或 NULL，且至少有一侧界限。不可将两种作用域混用。
const trimChars = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,'
  + '8200,8201,8202,8232,8233,8239,8287,12288,65279)';
function matches(table: Source, row: Image): string {
  if (table === 'field_dictionary') {
    return `(${row}.process_code=v.scope_key OR ${row}.process_code IS NULL) AND `
      + `(${row}.safe_range_min IS NOT NULL OR ${row}.safe_range_max IS NOT NULL)`;
  }
  const scope = `trim(coalesce(${row}.process_code,''),${trimChars})`;
  return `${row}.enabled=1 AND (${scope}='' OR ${scope}=v.scope_key)`;
}

// 所有标识符来自上述常量。UPDATE 同时考虑迁出、迁入、停用与启用；
// IS NOT 保留 NULL 和实值 0 的区别；无关备注、同值回写不消耗代次。
const tables = Object.keys(sources) as Source[];
const triggers = tables.flatMap(table => operations.map(op => {
  const name = `trg_w51_delta_${table}_${op.toLowerCase()}`;
  const images: Image[] = op === 'UPDATE' ? ['OLD', 'NEW'] : [op === 'INSERT' ? 'NEW' : 'OLD'];
  const match = images.map(row => `(${matches(table, row)})`).join(' OR ');
  const when = op === 'UPDATE'
    ? ' WHEN ' + sources[table].split(' ').map(col => `OLD.${col} IS NOT NEW.${col}`).join(' OR ')
    : '';
  const sql = `CREATE TRIGGER ${name} AFTER ${op} ON ${table}${when} BEGIN
    INSERT INTO evidence_definition_epochs(root_uid,kind,scope_key,source)
      SELECT v.artifact_uid,v.kind,v.scope_key,'${table}:${op}' FROM artifact_versions v
      WHERE v.kind='CONSTRAINT_SET' AND v.status IN ('ACTIVE','SUPERSEDED') AND (${match})
        AND NOT EXISTS (SELECT 1 FROM evidence_definition_epochs ep WHERE ep.root_uid=v.artifact_uid)
        AND EXISTS (SELECT 1 FROM artifact_dependency_edges e JOIN production_evidence_snapshots s
          ON s.artifact_uid=e.downstream_uid WHERE e.upstream_uid=v.artifact_uid
          AND s.snapshot_contract_version=2 AND s.snapshot_status='VALID');
  END`;
  return { name, sql };
}));

export function verifyEvidenceDefinitionDelta(db: Database.Database): void {
  verifyV125EvidenceDefinitionGate(db);
  // SQLite 可能在首次 DML 才解析触发器列名。升级和重启时先编译源列投影，
  // 不写测试行、不把同名空壳触发器当成已安装。
  for (const table of tables) {
    db.prepare(`SELECT ${sources[table].split(' ').join(',')} FROM main.${table} LIMIT 0`);
  }
  const lookup = db.prepare("SELECT sql FROM main.sqlite_master WHERE type='trigger' AND name=?");
  for (const { name, sql } of triggers) {
    const row = lookup.get(name) as { sql: string } | undefined;
    if (row?.sql !== sql) throw new Error(`W51_DELTA_TRIGGER_MISMATCH:${name}`);
  }
}

export const evidenceDefinitionDelta: Omit<VersionedMigration, 'version'> = {
  label: 'V7.0 W5-1：表达式、机理关联与字段界限变更同步失效生产证据',
  statements: [],
  run: db => {
    // 登记器持有外层版本事务；内层 savepoint 确保末条冲突时也不留下部分触发器。
    db.transaction(() => {
      for (const { sql } of triggers) db.exec(sql);
      verifyEvidenceDefinitionDelta(db);
    })();
  },
};

// 仅供受控逆向：不删 v125 对象、代次、失效日志或恢复已失效的证据。
export const EVIDENCE_DEFINITION_DELTA_REVERSE_SQL = triggers
  .map(({ name }) => `DROP TRIGGER IF EXISTS main.${name};`).join('\n');
