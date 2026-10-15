import { getDatabase } from '../main/database';
import { bindingFields, type RuleBinding } from './constraint-rule-binding';

type ScopeInput = { target_scope_type: string; target_scope_code: string };
type Owner = { process_code: string | null };
export type BindingScope = { kind: 'process'; process_code: string } | { kind: 'shared' } | { kind: 'unknown' };

/** 作用域元数据与活跃节点共同核对；歧义不选择任一工艺。 */
export function resolveConstraintBindingScope(db: ReturnType<typeof getDatabase>, scope: ScopeInput): BindingScope {
  const { target_scope_type: type, target_scope_code: code } = scope;
  if (!code || type === 'global') return { kind: 'unknown' };
  let owners: Owner[] = [];
  if (type === 'metric' || type === 'field') {
    owners = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').all(code) as Owner[];
  } else if (type === 'unit') {
    owners = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE is_active=1 AND (node_id=? OR node_code=?)').all(code, code) as Owner[];
  } else if (type === 'area' || type === 'stage') {
    const table = type === 'area' ? 'cp_graph_area_defs' : 'cp_graph_stage_defs';
    const column = type === 'area' ? 'area_code' : 'stage_code';
    const parent = type === 'area' ? 'parent_area_code' : 'parent_stage_code';
    owners = [...db.prepare(`SELECT process_code FROM ${table} WHERE ${column}=?`).all(code),
      ...db.prepare(`SELECT process_code FROM cp_graph_nodes WHERE is_active=1 AND ${parent}=?`).all(code)] as Owner[];
  }
  const codes = [...new Set(owners.map(row => row.process_code).filter((pc): pc is string => typeof pc === 'string' && pc.trim().length > 0))];
  if (codes.length === 1) return { kind: 'process', process_code: codes[0] };
  if (owners.length && owners.every(row => row.process_code === null)) return { kind: 'shared' };
  return { kind: 'unknown' };
}

export function assertConstraintBindingScope(db: ReturnType<typeof getDatabase>, scope: ScopeInput, binding: RuleBinding | null): void {
  if (!binding) return;
  const resolved = resolveConstraintBindingScope(db, scope);
  if (resolved.kind === 'unknown') throw new Error('规则作用域无法归属唯一工艺，请先选择明确的规则范围');
  for (const code of bindingFields(binding)) {
    const row = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(code) as Owner | undefined;
    if (!row || (row.process_code !== null && !(resolved.kind === 'process' && row.process_code === resolved.process_code))) {
      throw new Error('结构化约束参数不属于规则工艺范围；已有异常绑定仅可原样保留');
    }
  }
}
