// SQLite aliases below are internal constants, never interpolated from IPC data.
// Use exactly the same scope in root hashing and lifecycle invalidation. An empty
// legacy scope is conservative; a nonempty stage/area needs an actual plant owner.
export function evidenceRuleScopeSql(rule: 'r'|'OLD'|'NEW', process: 'v.scope_key'|'p.pc'): string {
  const typ = rule+'.target_scope_type', code = rule+'.target_scope_code';
  return `(${typ}='global' OR ${code}='' OR
    (${typ}='metric' AND EXISTS (SELECT 1 FROM field_dictionary d WHERE d.process_code=${process} AND d.field_code=${code})) OR
    (${typ}='unit' AND EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.process_code=${process} AND n.is_active=1 AND ${code} IN (n.node_id,n.node_code))) OR
    (${typ}='area' AND (EXISTS (SELECT 1 FROM cp_graph_area_defs a WHERE a.process_code=${process} AND a.area_code=${code})
      OR EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.process_code=${process} AND n.is_active=1 AND n.parent_area_code=${code}))) OR
    (${typ}='stage' AND (EXISTS (SELECT 1 FROM cp_graph_stage_defs s WHERE s.process_code=${process} AND s.stage_code=${code})
      OR EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.process_code=${process} AND n.is_active=1 AND n.parent_stage_code=${code})))
    OR (${typ}='process' AND ${code}=${process}))`;
}

/** SQL alias o is fixed. Capture is a route, not verification. Require the exact
 * task consumption and a separately verified cell before any model credit.
 * A snapshot must not borrow a review received after its cut-off. */
export function verifiedCaptureSql(cutoff: 'snapshot' | 'current' = 'current'): string {
  const zoned = (field: string): string => `(${field} GLOB '????-??-??T??:??:??*Z'
    OR ${field} GLOB '????-??-??T??:??:??*[+-]??:??')`;
  return `(o.actual_capture_method='TASK_MEASUREMENT' AND o.predicted_value IS NOT NULL
    AND o.actual_value IS NOT NULL AND ${zoned('o.created_at')} AND ${zoned('o.observed_at')}
    AND julianday(o.created_at)<julianday(o.observed_at)
    AND EXISTS (
      SELECT 1 FROM data_lineage_records l
      JOIN data_usage_links u ON u.lineage_id=l.id AND u.consumer_type='task'
        AND u.consumer_id=CAST(o.task_id AS TEXT)
      JOIN analysis_tasks t ON t.id=o.task_id AND t.data_origin=o.data_origin
        AND t.production_batch_id=o.batch_id
      JOIN production_batches b ON b.id=o.batch_id AND b.status='confirmed' AND b.process_code=t.process_code
      JOIN ml_model_registry m ON m.id=o.model_registry_id AND m.process_code=t.process_code
      WHERE l.id=o.actual_lineage_id AND l.field_code=o.target_field_code
        AND l.acquisition_source='FILE' AND l.value_kind='OBSERVED' AND l.source_system='LIMS_FILE_EXPORT'
        AND l.verification_status IN ('VERIFIED','APPROVED')
        AND length(trim(l.verified_by))>0 AND l.verified_by<>l.source_declared_by
        AND l.unit=o.actual_unit AND length(trim(l.unit))>0
        AND CASE WHEN json_valid(l.current_value_json) THEN json_extract(l.current_value_json,'$') END=o.actual_value
        AND ${zoned('l.verified_at')} AND julianday(l.verified_at)>=julianday(o.observed_at)
        AND julianday(l.verified_at)<=julianday(${cutoff==='snapshot'?'?':"'now'"})
    ))`;
}
