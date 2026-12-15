import { evidenceRuleScopeSql } from '../../shared/contracts/evidence-rule-scope';
import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';
import { contentSha256 } from '../../shared/contracts/canonical-hash';

// SQLite supplies the transitive closure. The callback is pure: it never reenters
// the database and never runs renderer input. Use the same canonical impact as G3.
export function bindEvidenceDefinitionFunctions(db: Database.Database): void {
  db.function('cg_w51_impact', { deterministic: true }, (root: string, rows: string) => {
    const by_kind: Record<string, string[]> = {}; const affected_uids: string[] = [];
    for (const [uid, kind] of JSON.parse(rows) as [string, string][]) {
      affected_uids.push(uid); (by_kind[kind] ??= []).push(uid);
    }
    affected_uids.sort(); Object.values(by_kind).forEach(list => list.sort());
    return JSON.stringify({ root_uid: root, affected_uids, by_kind });
  });
  db.function('cg_w51_impact_sha', { deterministic: true }, (json: string) => contentSha256(JSON.parse(json)));
}

type Source = { table: string; kind: string; columns: string; match: (r: 'OLD'|'NEW') => string };
const processScope = (r: string): string => `v.scope_key=${r}.process_code`;
const fieldScope = (field: string) => (r: string): string => `EXISTS (SELECT 1 FROM field_dictionary d WHERE d.process_code=v.scope_key AND d.field_code=${r}.${field})`;
const nodeScope = (r: string): string => `EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.process_code=v.scope_key AND n.is_active=1 AND n.node_id=${r}.node_id)`;
const ruleScope = (r:'OLD'|'NEW'): string => `${r}.enabled=1 AND ${evidenceRuleScopeSql(r,'v.scope_key')}`;
const all = (): string => '1';
const sources: Source[] = [
  {table:'cp_graph_nodes',kind:'GRAPH_REVISION',columns:'node_id process_code node_type node_code display_name z unit linked_field_code equipment_class parent_area_code parent_stage_code physical_constraints_json class_attrs_json is_active',match:r=>`${r}.is_active=1 AND ${processScope(r)}`},
  {table:'cp_graph_edges',kind:'GRAPH_REVISION',columns:'edge_id from_node to_node edge_type from_port to_port medium flow_quantity flow_unit linked_flow_field_code is_feedback_loop design_pressure design_temperature design_params_json is_active',match:r=>`${r}.is_active=1 AND EXISTS(SELECT 1 FROM cp_graph_nodes n JOIN cp_graph_nodes m ON n.process_code=m.process_code WHERE n.process_code=v.scope_key AND n.is_active=1 AND m.is_active=1 AND n.node_id=${r}.from_node AND m.node_id=${r}.to_node)`},
  {table:'cp_graph_area_defs',kind:'GRAPH_REVISION',columns:'area_code area_name area_segment process_code',match:processScope},
  {table:'cp_graph_stage_defs',kind:'GRAPH_REVISION',columns:'stage_code stage_name area_code process_code',match:processScope},
  {table:'cp_graph_node_metrics',kind:'GRAPH_REVISION',columns:'node_id field_code sort_order is_external_send',match:nodeScope},
  {table:'field_dictionary',kind:'FIELD_SEMANTIC_SET',columns:'field_code process_code unit semantic_id semantic_revision variable_role is_manipulable can_ml_input normal_range_min normal_range_max max_step_change quantity_kind canonical_unit value_semantics instrument_role decision_role medium phase basis_mass_or_molar basis_dry_or_wet basis_actual_or_standard basis_ref_temperature_c basis_ref_pressure_kpa mapping_status mapping_confidence source_profile_id source_tag asset_id',match:processScope},
  {table:'field_classification',kind:'FIELD_SEMANTIC_SET',columns:'field_code classification enabled restore_whitelist external_send_allowed',match:fieldScope('field_code')},
  {table:'constraint_rules',kind:'CONSTRAINT_SET',columns:'rule_code rule_name rule_type target_scope_type target_scope_code trigger_expression binding_form binding_json lower_bound upper_bound priority_level hit_action enabled source pack_id',match:ruleScope},
  {table:'industrial_limits',kind:'CONSTRAINT_SET',columns:'param_code min_value max_value unit enabled',match:r=>`${r}.enabled=1 AND ${fieldScope('param_code')(r)}`},
  {table:'units',kind:'UNIT_SET',columns:'unit_code dimension convertible pack_id',match:all},
  {table:'unit_conversions',kind:'UNIT_SET',columns:'from_unit to_unit factor offset dimension pack_id',match:all},
  {table:'field_type_dimensions',kind:'UNIT_SET',columns:'standard_field_type m_exp l_exp t_exp theta_exp dimensionless pack_id',match:all},
];

const actions = ['INSERT','UPDATE','DELETE'] as const;
const name = (table: string, op: string): string => `trg_w51_${table}_${op.toLowerCase()}`;
export function verifyV125EvidenceDefinitionGate(db: Database.Database): void {
  const expected = ['evidence_definition_epochs','idx_evidence_epoch_scope','trg_w51_publish_impact','trg_w51_apply_impact',
    ...sources.flatMap(s=>actions.map(op=>name(s.table,op)))];
  const rows = new Set((db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%w51%' OR name IN ('evidence_definition_epochs','idx_evidence_epoch_scope')").all() as {name:string}[]).map(r=>r.name));
  if (expected.some(n=>!rows.has(n))) throw new Error('V125_EVIDENCE_DEFINITION_SCHEMA_INCOMPLETE');
}
export const migration: VersionedMigration = {
  version: 125, label: 'V7.0 W5-1：定义变更与证据失效同事务', statements: [],
  run: db => {
    bindEvidenceDefinitionFunctions(db);
    db.exec(`CREATE TABLE evidence_definition_epochs (
      id INTEGER PRIMARY KEY, root_uid TEXT NOT NULL UNIQUE REFERENCES artifact_versions(artifact_uid),
      kind TEXT NOT NULL, scope_key TEXT NOT NULL, source TEXT NOT NULL);
      CREATE INDEX idx_evidence_epoch_scope ON evidence_definition_epochs(kind,scope_key,id);
      CREATE TRIGGER trg_w51_publish_impact AFTER INSERT ON evidence_definition_epochs BEGIN
        INSERT INTO artifact_invalidations(invalidation_id,root_uid,trigger,target_status,reason,impact_json,impact_sha256,actor,created_at)
        SELECT 'w51-'||NEW.id,NEW.root_uid,'CONFIG_CHANGED_V7','STALE',NEW.source,impact,cg_w51_impact_sha(impact),'definition-write',strftime('%Y-%m-%dT%H:%M:%fZ','now')
          FROM (SELECT cg_w51_impact(NEW.root_uid,(
            WITH RECURSIVE down(uid) AS (
              SELECT NEW.root_uid UNION SELECT e.downstream_uid FROM artifact_dependency_edges e JOIN down ON e.upstream_uid=down.uid
                JOIN artifact_versions a ON a.artifact_uid=e.downstream_uid WHERE a.status<>'REVOKED')
            SELECT json_group_array(json_array(a.artifact_uid,a.kind)) FROM down
            JOIN artifact_versions a ON a.artifact_uid=down.uid WHERE down.uid<>NEW.root_uid
          )) AS impact);
      END;
      CREATE TRIGGER trg_w51_apply_impact AFTER INSERT ON artifact_invalidations
        WHEN NEW.trigger='CONFIG_CHANGED_V7' BEGIN
        UPDATE artifact_versions SET status='STALE',invalidation_id=NEW.invalidation_id,
          invalidated_at=NEW.created_at,invalidation_reason=NEW.reason WHERE status='ACTIVE'
          AND (artifact_uid=NEW.root_uid OR artifact_uid IN (SELECT value FROM json_each(NEW.impact_json,'$.affected_uids')));
        UPDATE production_evidence_snapshots SET snapshot_status='STALE',invalidated_at=NEW.created_at,invalidation_reason=NEW.reason
          WHERE snapshot_contract_version=2 AND snapshot_status='VALID'
            AND artifact_uid IN (SELECT value FROM json_each(NEW.impact_json,'$.affected_uids'));
      END;`);
    for (const src of sources) for (const op of actions) {
      const cols = src.columns.split(' ');
      const when = op === 'UPDATE' ? ' WHEN '+cols.map(c=>`OLD.${c} IS NOT NEW.${c}`).join(' OR ') : '';
      const images: Array<'OLD'|'NEW'> = op === 'INSERT' ? ['NEW'] : op === 'DELETE' ? ['OLD'] : ['OLD','NEW'];
      const match = images.map(r=>'('+src.match(r)+')').join(' OR ');
      db.exec(`CREATE TRIGGER ${name(src.table,op)} AFTER ${op} ON ${src.table}${when} BEGIN
        INSERT INTO evidence_definition_epochs(root_uid,kind,scope_key,source)
          SELECT v.artifact_uid,v.kind,v.scope_key,'${src.table}:${op}' FROM artifact_versions v
          WHERE v.kind='${src.kind}' AND v.status IN ('ACTIVE','SUPERSEDED') AND (${match})
            AND NOT EXISTS (SELECT 1 FROM evidence_definition_epochs retired WHERE retired.root_uid=v.artifact_uid)
            AND EXISTS (SELECT 1 FROM artifact_dependency_edges e JOIN production_evidence_snapshots s
              ON s.artifact_uid=e.downstream_uid WHERE e.upstream_uid=v.artifact_uid
              AND s.snapshot_contract_version=2 AND s.snapshot_status='VALID');
      END`);
    }
    verifyV125EvidenceDefinitionGate(db);
  },
};
export const V125_REVERSE_SQL = sources.flatMap(s=>actions.map(op=>`DROP TRIGGER IF EXISTS ${name(s.table,op)};`)).join('\n')
  + '\nDROP TRIGGER IF EXISTS trg_w51_publish_impact; DROP TRIGGER IF EXISTS trg_w51_apply_impact; DROP TABLE IF EXISTS evidence_definition_epochs;';
