/**
 * W3-4 local database snapshot -> pure topology module. Reads only the requested process.
 * Unit and precision evidence come from the central quantity registry, not graph labels.
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { getDefaultInstrumentPrecision } from './industry-pack-service';
import { industrialQuantityService } from './industrial-quantity-service';
import { DimensionError } from './industrial-quantity';
import {
  deriveGraphBalance, GRAPH_MASS_FLOW_BASE_UNIT, GRAPH_MASS_FLOW_DIMENSION,
  type GraphBalanceDerivation, type GraphBalanceEdge, type GraphBalanceField, type GraphBalanceNode,
} from './graph-balance-derivation';

type NodeRow = Omit<GraphBalanceNode, 'has_level_measurement'> & { has_level_measurement: number };
type FieldRow = Pick<GraphBalanceField, 'field_code' | 'process_code' | 'canonical_unit' | 'quantity_kind' | 'mapping_status' | 'mapping_confidence' | 'basis_mass_or_molar' | 'value_semantics' | 'basis_dry_or_wet' | 'precision_abs'>
  & { unit: string | null };

function baseRate(fieldCode: string, raw: number, unit: string, db: Database.Database): number | null {
  try {
    const q = industrialQuantityService.fromField(fieldCode, raw, unit, db);
    return q.dim === GRAPH_MASS_FLOW_DIMENSION && q.baseUnit === GRAPH_MASS_FLOW_BASE_UNIT ? q.value : null;
  } catch (error) {
    if (error instanceof DimensionError) return null;
    throw error;
  }
}

function buildField(f: FieldRow, db: Database.Database): GraphBalanceField {
  const uncooked = { ...f, precision_abs: null, base_unit: null, dimension: null, default_precision_relative: null };
  if (f.quantity_kind !== 'MASS_FLOW' || f.mapping_status !== 'APPROVED' || !f.canonical_unit?.trim()) return uncooked;
  const zero = baseRate(f.field_code, 0, f.canonical_unit, db);
  const one = baseRate(f.field_code, 1, f.canonical_unit, db);
  // An offset or negative slope is not an admissible mass-flow conversion.
  if (zero !== 0 || one === null || !Number.isFinite(one) || one <= 0) return uncooked;

  let precision: number | null = null, fallback: number | null = null;
  if (f.precision_abs !== null) {
    if (Number.isFinite(f.precision_abs) && f.precision_abs > 0 && f.unit?.trim() && baseRate(f.field_code, 0, f.unit, db) === 0) {
      const converted = baseRate(f.field_code, f.precision_abs, f.unit, db);
      if (converted !== null && Number.isFinite(converted) && converted > 0) precision = converted;
    }
    // Never replace an invalid declared precision with a template estimate.
  } else {
    fallback = getDefaultInstrumentPrecision(f.process_code!, f.field_code, db)?.relative_precision ?? null;
  }

  return {
    ...uncooked, dimension: GRAPH_MASS_FLOW_DIMENSION, base_unit: GRAPH_MASS_FLOW_BASE_UNIT,
    precision_abs: precision, default_precision_relative: fallback,
  };
}

export function deriveCurrentGraphBalance(processCode: string, db: Database.Database = getDatabase()): GraphBalanceDerivation {
  return db.transaction(() => {
    const nodes = db.prepare(`
      SELECT n.node_id, n.process_code, n.is_active, n.node_type, n.equipment_class,
             EXISTS (
               SELECT 1
                 FROM field_dictionary f
                WHERE f.process_code = n.process_code
                  AND (f.quantity_kind = 'LEVEL' OR f.standard_field_type = 'level')
                  AND (f.field_code = n.linked_field_code OR EXISTS (
                    SELECT 1 FROM cp_graph_node_metrics m
                     WHERE m.node_id = n.node_id AND m.field_code = f.field_code
                  ))
             ) AS has_level_measurement
        FROM cp_graph_nodes n
       WHERE n.process_code = ? AND n.is_active = 1
    `).all(processCode) as NodeRow[];
    // Include edges touching a scoped node even when the other endpoint is invalid;
    // dropping them here would make incomplete equations falsely look closed.
    const edges = db.prepare(`
      SELECT e.edge_id,e.from_node,e.to_node,e.edge_type,e.is_active,e.linked_flow_field_code
        FROM cp_graph_edges e
       WHERE e.is_active = 1 AND e.edge_type = 'material'
         AND (e.from_node IN (SELECT node_id FROM cp_graph_nodes WHERE process_code = ? AND is_active = 1)
           OR e.to_node IN (SELECT node_id FROM cp_graph_nodes WHERE process_code = ? AND is_active = 1))
    `).all(processCode, processCode) as GraphBalanceEdge[];
    const referenced = new Set(edges.map(e => e.linked_flow_field_code?.trim()).filter(Boolean));
    const fields = (db.prepare(`
      SELECT field_code, process_code, unit, canonical_unit, quantity_kind, mapping_status, mapping_confidence, basis_mass_or_molar, value_semantics, basis_dry_or_wet, precision_abs
        FROM field_dictionary WHERE process_code = ?
    `).all(processCode) as FieldRow[]).filter(f => referenced.has(f.field_code)).map(f => buildField(f, db));

    return deriveGraphBalance({
      process_code: processCode,
      nodes: nodes.map(n => ({ ...n, has_level_measurement: n.has_level_measurement === 1 })),
      edges, fields,
    });
  })();
}
