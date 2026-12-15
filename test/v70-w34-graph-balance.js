'use strict';
/**
 * W3-4 Q-008/Q-010: runtime topology contract. Run after build:
 * node --test test/v70-w34-graph-balance.js
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const {
  deriveGraphBalance, GRAPH_MASS_FLOW_DIMENSION, GRAPH_MASS_FLOW_BASE_UNIT,
} = require('../dist/services/graph-balance-derivation');

function snapshot() {
  const process_code = 'fixture';
  const node = (id, type) => ({node_id: id, node_type: type, process_code, is_active: 1});
  const edge = (id, from, to) => ({edge_id: id, from_node: from, to_node: to, edge_type: 'material', is_active: 1, linked_flow_field_code: id});
  const edges = [
    edge('a-feed','source','station-1'),
    edge('b-middle','station-1','station-2'),
    edge('c-bypass','station-1','sink'),
    edge('d-product','station-2','sink'),
  ];
  return {
    process_code,
    nodes: [node('source','source'),node('station-1','unit'),node('station-2','unit'),node('sink','sink')],
    edges,
    fields: edges.map(e => ({
      field_code: e.edge_id, process_code, canonical_unit: 'kg/h', quantity_kind: 'MASS_FLOW',
      mapping_status: 'APPROVED', mapping_confidence:1, basis_mass_or_molar:'MASS', basis_dry_or_wet:'WET', value_semantics:'RATE', dimension: GRAPH_MASS_FLOW_DIMENSION, base_unit: GRAPH_MASS_FLOW_BASE_UNIT,
      precision_abs: 1, default_precision_relative: null,
    })),
  };
}

test('three stations with bypass yield signed two-row incidence and stable fingerprint', () => {
  const x = snapshot();
  const result = deriveGraphBalance(x);
  assert.equal(result.diagnostics.length, 0);
  const { definition } = result;
  assert.deepEqual(definition.equations.map(e => e.node_id), ['station-1','station-2']);
  const ids = definition.variables.map(v => v.term_id);
  assert.deepEqual(ids, ['a-feed','b-middle','c-bypass','d-product']);
  // Same columns and rows used by the genuine Python solve, not one net sum over the plant.
  assert.deepEqual(definition.equations.map(row => ids.map(id => row.terms.find(t => t.term_id === id)?.coefficient ?? 0)), [
    [1,-1,-1,0],
    [0,1,0,-1],
  ]);
  assert.deepEqual(deriveGraphBalance({
    ...x, nodes: [...x.nodes].reverse(), edges: [...x.edges].reverse(), fields: [...x.fields].reverse(),
  }), result);
  x.fields[0].precision_abs = 2;
  assert.notEqual(deriveGraphBalance(x).fingerprint, result.fingerprint, '精度变更不可复用旧冻结证据');
});

test('unbound edge is one latent column shared by opposite-sign equations, never an observed zero', () => {
  const x = snapshot();
  x.edges[1].linked_flow_field_code = null;
  const r = deriveGraphBalance(x);
  const col = r.definition.variables.find(v => v.term_id === 'b-middle');
  assert.equal(col.field_code, null);
  assert.equal(col.precision_abs, null);
  assert.equal(col.default_precision_relative, null);
  assert.deepEqual(r.definition.equations.map(row => row.terms.find(t => t.term_id === col.term_id).coefficient), [-1,1]);
  assert.ok(r.diagnostics.some(d => d.code === 'UNBOUND_FLOW' && d.edge_id === 'b-middle'));
});

test('invalid binding drops a whole affected equation; no invented retained input/output', () => {
  for (const [patch, reason] of [
    [{canonical_unit:null},'FLOW_CANONICAL_UNIT_MISSING'],
    [{mapping_status:'DRAFT'},'FLOW_FIELD_NOT_CONFIRMED'],
    [{mapping_confidence:0.7999},'FLOW_FIELD_NOT_CONFIRMED'],[{mapping_confidence:null},'FLOW_FIELD_NOT_CONFIRMED'],
    [{basis_mass_or_molar:'MOLAR'},'FLOW_MASS_BASIS_UNCONFIRMED'],[{basis_mass_or_molar:null},'FLOW_MASS_BASIS_UNCONFIRMED'],
    [{basis_dry_or_wet:null},'FLOW_DRY_WET_BASIS_UNCONFIRMED'],[{value_semantics:null},'FLOW_SEMANTICS_INCOMPATIBLE'],
    [{value_semantics:'TOTAL'},'FLOW_SEMANTICS_INCOMPATIBLE'],
    [{dimension:'L3T-1',quantity_kind:'VOLUME_FLOW'},'FLOW_DIMENSION_INCOMPATIBLE'],
    [{base_unit:'kg/s'},'FLOW_DIMENSION_INCOMPATIBLE'],
    [{process_code:'elsewhere'},'FLOW_FIELD_NOT_IN_PROCESS'],
  ]) {
    const x = snapshot(); Object.assign(x.fields[0],patch);
    const r = deriveGraphBalance(x);
    assert.deepEqual(r.definition.equations.map(row => row.node_id), ['station-2']);
    assert.ok(r.diagnostics.some(d => d.edge_id === 'a-feed' && d.code === reason), reason);
    assert.ok(r.diagnostics.some(d => d.node_id === 'station-1' && d.code === 'EQUATION_INCOMPLETE'));
  }
});

test('mixed-process live edge never becomes an implicit boundary, dead/non-material edges are ignored', () => {
  const x = snapshot();
  x.nodes.push({node_id:'outside',process_code:'elsewhere',is_active:1,node_type:'unit'});
  const foreign = {edge_id:'foreign',from_node:'outside',to_node:'station-1',edge_type:'material',is_active:1};
  x.edges.push(foreign,{...foreign,edge_id:'off',is_active:0,to_node:'station-2'},{...foreign,edge_id:'energy',edge_type:'energy',to_node:'station-2'});
  const r = deriveGraphBalance(x);
  assert.deepEqual(r.definition.equations.map(row => row.node_id), ['station-2']);
  assert.ok(r.diagnostics.some(d => d.edge_id === 'foreign' && d.code === 'EDGE_OUTSIDE_ACTIVE_PROCESS'));
  assert.equal(r.diagnostics.some(d => ['off','energy'].includes(d.edge_id)),false);
});

test('storage classes and declared levels exclude inventory nodes but keep neighboring boundary terms', () => {
  for (const attr of [{node_type:'tank'},{equipment_class:'feed_storage_bin'},{has_level_measurement:true}]) {
    const x = snapshot(); Object.assign(x.nodes[1], attr);
    const r = deriveGraphBalance(x);
    assert.deepEqual(r.definition.equations.map(row => row.node_id), ['station-2']);
    assert.ok(r.definition.variables.some(v => v.edge_id === 'b-middle'));
    assert.ok(r.diagnostics.some(d => d.node_id === 'station-1' && d.code === 'STORAGE_EXCLUDED'));
  }
});

test('one observation cannot masquerade as two independent streams and no-measurement geometries are not promoted', () => {
  const x = snapshot();
  x.edges[2].linked_flow_field_code = 'b-middle';
  const r = deriveGraphBalance(x);
  assert.equal(r.definition,null);
  assert.deepEqual(r.diagnostics.filter(d => d.code === 'FLOW_FIELD_REUSED').map(d => d.edge_id),['b-middle','c-bypass']);
  const noMeasure=snapshot();
  for (const e of noMeasure.edges) e.linked_flow_field_code = null;
  assert.equal(deriveGraphBalance(noMeasure).definition,null);
});

test('default precision remains explicitly separate from configured evidence', () => {
  const x = snapshot();
  const field = x.fields[0];
  field.default_precision_relative = 0.01;
  let v = deriveGraphBalance(x).definition.variables[0];
  assert.equal(v.precision_abs,1);
  assert.equal(v.default_precision_relative,null);
  field.precision_abs = null;
  v = deriveGraphBalance(x).definition.variables[0];
  assert.equal(v.precision_abs,null);
  assert.equal(v.default_precision_relative,0.01);
});

test('dry and wet/undeclared mass are not summed even when dimension and base unit match', () => {
  const x = snapshot();
  x.fields[0].basis_dry_or_wet = 'DRY';
  x.fields[1].basis_dry_or_wet = 'WET';
  x.fields[3].basis_dry_or_wet = 'DRY';
  let r = deriveGraphBalance(x);
  assert.equal(r.definition,null);
  assert.deepEqual(r.diagnostics.filter(d => d.code === 'EQUATION_BASIS_MISMATCH').map(d => d.node_id),['station-1','station-2']);
  for (const field of x.fields) field.basis_dry_or_wet = 'WET';
  r = deriveGraphBalance(x);
  assert.equal(r.definition.equations.length,2);
});

test('a single unobserved edge cannot join two declared incompatible mass bases', () => {
  const x = snapshot();
  x.edges[1].linked_flow_field_code = null;
  x.fields[0].basis_dry_or_wet = 'DRY';
  x.fields[2].basis_dry_or_wet = 'DRY';
  x.fields[3].basis_dry_or_wet = 'WET';
  const r = deriveGraphBalance(x);
  assert.equal(r.definition,null);
  assert.deepEqual(r.diagnostics.filter(d => d.code === 'LATENT_BASIS_MISMATCH').map(d => [d.node_id,d.edge_id]),[
    ['station-1','b-middle'],['station-2','b-middle'],
  ]);
});
