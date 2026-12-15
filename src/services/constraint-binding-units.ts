import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { bindingFields, evaluateBinding, type BindingEvalInput, type BindingEvalResult, type BindingViolation, type RuleBinding } from './constraint-rule-binding';
import { DIM_TEMPERATURE, DIM_TEMPERATURE_DELTA, industrialQuantityService as quantities, normalizeUnitCode } from './industrial-quantity-service';
import { makeQuantity } from './industrial-quantity';

type DB = Database.Database;
export type UnitMap = Record<string,string | null>;
export interface BindingUnitEvidence {
  currentUnits: UnitMap;   // actually recorded units of these measurements
  proposedUnits: UnitMap; // unit of the restored coordinate / generated candidate
  nativeUnits?: UnitMap;  // unit in which a single-field max_change is declared
}
type Affine = { factor: number; offset: number; from: string; to: string; dim: string };
type ConversionPair = { current: Affine | null; proposed: Affine | null };
export type FrozenBindingUnits = Record<string, ConversionPair>;
type CheckedViolation = BindingViolation & { observed_change?: number; baseline_value?: number };
export type UnitCheckedBindingResult = Omit<BindingEvalResult,'violations'> & { violations: CheckedViolation[] };

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o,k);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const canon = (s?: string|null) => normalizeUnitCode(s?.replace(/^deg([CF])$/i,'$1'));

/** Unit follows the selected numerical fact, never a current dictionary guess.
 * Missing or conflicting unit rows are deliberately retained as null. */
export function readTaskSourceUnits(taskId: number, db: DB = getDatabase()): UnitMap {
  const out: UnitMap = Object.create(null);
  for (const [table, column] of [
    ['task_process_metric_values','actual_value'], ['task_raw_material_metric_values','value_number'],
    ['task_product_result_values','COALESCE(actual_value_number,current_value_number)'],
  ] as const) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>;
    if (!cols.length) continue;
    const unit = cols.some(c=>c.name==='unit') ? 'unit' : 'NULL';
    const rows = db.prepare(`SELECT field_code, ${unit} as u FROM ${table} WHERE task_id=? AND ${column} IS NOT NULL`).all(taskId) as Array<{field_code:string;u:string|null}>;
    for (const r of rows) {
      const u = typeof r.u === 'string' && r.u.trim() ? r.u.trim() : null;
      if (!own(out,r.field_code)) out[r.field_code] = u;
      else if (!u || canon(out[r.field_code])!==canon(u)) out[r.field_code]=null;
    }
  }
  return out;
}

function conversion(code:string, source:string|null|undefined, target:string|null|undefined, db:DB): Affine | null {
  if (!source || !target) return null;
  const from=canon(source), to=canon(target);
  if (!from || !to) return null;
  try {
    const sourceDim=quantities.dimensionOfUnit(from,db), targetDim=quantities.dimensionOfUnit(to,db);
    const declared=quantities.dimensionOfField(code,db);
    if (!sourceDim || !targetDim || sourceDim!==targetDim) {
      // A registered display-only unit (such as pH) has no affine conversion
      // to another unit. Only identical units with field dimension evidence work.
      if (from!==to || !declared || sourceDim || targetDim) return null;
      const row=db.prepare("SELECT unit FROM field_dictionary WHERE field_code=?").get(code) as {unit:string|null}|undefined;
      const known=db.prepare("SELECT 1 FROM units WHERE unit_code=? AND convertible=0 LIMIT 1").get(from);
      return row && canon(row.unit)===from && known ? {factor:1,offset:0,from,to,dim:declared} : null;
    }
    if (declared && declared!==sourceDim && !(declared===DIM_TEMPERATURE_DELTA && sourceDim===DIM_TEMPERATURE)) return null;
    // A K/C symbol alone cannot tell whether the reading is a temperature or a difference.
    if (sourceDim===DIM_TEMPERATURE && !declared) return null;
    const dim=declared || sourceDim;
    const convert = (v:number) => {
      const b=quantities.convertToBase(v,from,dim,db);
      return quantities.toDisplay(makeQuantity(b.value,b.baseUnit,dim),to,db).value;
    };
    const offset=convert(0), factor=convert(1)-offset;
    return finite(factor) && factor>0 && finite(offset) ? {factor,offset,from,to,dim} : null;
  } catch { return null; }
}

// Capture scale, offset and source as part of the constraint set hash. Replaying
// a frozen set does not consult a newer conversion table or newer field labels.
export function freezeBindingUnits(binding:RuleBinding, evidence:BindingUnitEvidence, db?:DB): FrozenBindingUnits {
  const out:FrozenBindingUnits=Object.create(null);
  if (binding.form==='forbidden' && binding.max_change===null) return out;
  for (const code of bindingFields(binding)) {
    const cu=evidence.currentUnits[code], pu=evidence.proposedUnits[code];
    const unit = binding.form==='forbidden'
      ? evidence.nativeUnits?.[code] || (cu && pu && canon(cu)===canon(pu) ? cu : null)
      : binding.unit;
    try {
      const d=db??getDatabase();
      out[code]={current:conversion(code,cu,unit,d),proposed:conversion(code,pu,unit,d)};
    } catch { out[code]={current:null,proposed:null}; }
  }
  return out;
}

export function evaluateBindingWithFrozenUnits(binding:RuleBinding, input:BindingEvalInput, plan:FrozenBindingUnits): UnitCheckedBindingResult {
  if (binding.form==='forbidden' && binding.max_change===null) return evaluateBinding(binding,input);
  const normalized:BindingEvalInput={current:Object.create(null),proposed:Object.create(null)};
  const fields=bindingFields(binding);
  const touched=fields.filter(code=>own(input.proposed,code));
  if (!touched.length) return {state:'not_applicable',violations:[],missing:[]};
  const missing=new Set<string>(), dimensions=new Set<string>();
  const conv=(value:number|null, fact:Affine|null|undefined, code:string) => {
    if (value===null) return null;
    if (!finite(value) || !fact || !finite(fact.factor) || fact.factor<=0 || !finite(fact.offset) || !fact.dim) {missing.add(code);return null;}
    dimensions.add(fact.dim);
    const v=value*fact.factor+fact.offset;
    if (!finite(v)) {missing.add(code);return null;}
    return v;
  };
  for (const code of fields) {
    const pair=own(plan,code)?plan[code]:null;
    if (binding.form==='forbidden' && !own(input.proposed,code)) continue;
    if (!own(input.proposed,code) || binding.form==='forbidden') {
      const v=conv(input.current[code],pair?.current,code);
      if (v===null) missing.add(code); else normalized.current[code]=v;
    }
    if (own(input.proposed,code)) {
      const r=input.proposed[code];
      normalized.proposed[code]={lo:conv(r.lo,pair?.proposed,code),hi:conv(r.hi,pair?.proposed,code),magnitude_unknown:r.magnitude_unknown};
    }
  }
  if (binding.form!=='forbidden' && dimensions.size>1) fields.forEach(code=>missing.add(code));
  if (binding.form==='aggregate' && binding.method==='sum' && dimensions.has(DIM_TEMPERATURE)) fields.forEach(code=>missing.add(code));
  if (missing.size) return {state:'undetermined',violations:[],missing:[...missing]};
  const r=evaluateBinding(binding,normalized);
  return {...r,violations:r.violations.map(v=>v.kind==='STEP_EXCEEDED' && finite(v.value) && finite(normalized.current[v.field_code])
    ? {...v,baseline_value:normalized.current[v.field_code],observed_change:v.value-normalized.current[v.field_code]} : v)};
}

export function evaluateBindingInUnits(binding:RuleBinding, input:BindingEvalInput, evidence:BindingUnitEvidence, db?:DB): UnitCheckedBindingResult {
  return evaluateBindingWithFrozenUnits(binding,input,freezeBindingUnits(binding,evidence,db));
}
