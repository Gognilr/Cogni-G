/** R49 material receipts are definitions, NOT generic expression ASTs.
 * Turn only an existing, exactly executed homogeneous incidence system into
 * the shared restricted boolean AST. Never lower another rule or forge a pass. */
import type { ConstraintSet } from '../../shared/contracts/constraint-set';
import { constraintSetSha256, withConstraintSetHash } from '../../shared/contracts/constraint-set';
import { contentSha256 } from '../../shared/contracts/canonical-hash';
import { evaluateExprAst, validateExprAst, type ExprNode } from '../expression-ast';
import { finite, record, type Numbers } from './contracts';

type Sum = {features:string[];total:number;tolerance:0};
type Equation = {code:string;sign:number}[];
type Prepared = {set:ConstraintSet; physical:Sum[]};

export function balanceFormula(rows:Equation[],values:Numbers,mv:string[],forReverse:boolean) {
  if (!rows.length) return null;
  const physical:Sum[]=[], all=new Set<string>();
  let ast:ExprNode|null=null;
  for (const row of rows) {
    if (!row.some(x=>x.sign===1)||!row.some(x=>x.sign===-1)
        ||new Set(row.map(x=>x.code)).size!==row.length) return null;
    let lhs:ExprNode={t:'const',v:0},fixed=0;
    const moving:string[]=[];
    let side=0;
    for (const {code,sign} of row) {
      if(!code||!Object.hasOwn(values,code)||!finite(values[code])||(sign!==1&&sign!==-1)) return null;
      all.add(code);
      lhs={t:'bin',op:sign===1?'+':'-',l:lhs,r:{t:'field',code}};
      if(mv.includes(code)) {
        if(forReverse&&side!==0&&sign!==side) return null; // two moving sides cannot be sent as a sum
        side=sign; moving.push(code);
      } else fixed+=sign*values[code];
    }
    if(!finite(fixed)) return null;
    if(forReverse&&moving.length) physical.push({features:moving,total:-side*fixed,tolerance:0});
    // No guessed engineering tolerance: express exact closure in the existing AST.
    const zero:ExprNode={t:'const',v:0};
    const clause:ExprNode={t:'bin',op:'and',l:{t:'bin',op:'<=',l:lhs,r:zero},r:{t:'bin',op:'>=',l:lhs,r:zero}};
    ast=ast===null?clause:{t:'bin',op:'and',l:ast,r:clause};
  }
  if(!ast||!validateExprAst(ast).ok||!evaluateExprAst(ast,values)) return null;
  return {ast,physical,fields:[...all].sort()};
}

export function bindExistingBalance(original:ConstraintSet,task:number,measured:Numbers,units:Map<string,string|null>):Prepared|null {
  const {content_sha256:base,...body}=original;
  if (original.task_id!==task||original.status==='BLOCKED'||original.failure_codes.length||constraintSetSha256(body)!==base) return null;
  const balances=original.constraints.filter(c=>c.kind==='MASS_BALANCE'||c.kind==='ENERGY_BALANCE');
  if (!balances.length) return {set:original,physical:[]};
  const c=balances[0];
  if(balances.length!==1||c.kind!=='MASS_BALANCE'||c.status!=='READY'||!c.hard||c.operator!=='expression'
      ||c.source.source_type!=='reconciliation_models'||c.scope.process_code!==original.process_code
      ||!record(c.expression)||c.expression.source!=='SYSTEM_GRAPH'||c.expression.contract_version!==2) return null;
  const { graphBalanceFacts }=require('../graph-balance-facts') as typeof import('../graph-balance-facts');
  const proof=graphBalanceFacts(task);
  if(!proof.ok||proof.value.processCode!==original.process_code||proof.value.taskId!==task||proof.value.defaultPrecision) return null;
  const f=proof.value, def=f.definition;
  const digest=contentSha256({contract_version:2,source:'SYSTEM_GRAPH',...def});
  if(digest!==contentSha256(c.expression)||digest!==c.source.source_revision||!f.measured.every(Boolean)) return null;
  const {getDatabase}=require('../../main/database') as typeof import('../../main/database');
  const db=getDatabase();
  const ready=db.prepare(`SELECT e.payload_json FROM task_analysis_enrichments e
    JOIN reconciliation_runs r ON r.id=json_extract(e.payload_json,'$.run_id') AND r.model_id=e.model_version_id
    JOIN reconciliation_models m ON m.id=r.model_id AND m.version=r.model_version
    WHERE e.task_id=? AND e.kind='material_balance' AND e.status='READY'
      AND m.id=? AND m.contract_version=2 AND m.model_series_id=? AND m.definition_sha256=?
      AND r.status='PASSED' AND r.batch_id=? AND r.window_start=? AND r.window_end=?
      AND json_extract(r.evidence_json,'$.snapshot_sha256')=? LIMIT 2`)
    .all(task,c.source.source_id,'r49:graph:'+contentSha256(f.processCode),digest,f.batchId,f.windowStart,f.windowEnd,f.snapshotHash) as {payload_json:string}[];
  if (ready.length!==1) return null;
  const p:unknown=JSON.parse(ready[0].payload_json);
  const {reconciliationService}=require('../reconciliation-service') as typeof import('../reconciliation-service');
  if (!record(p)||p.model_id!==c.source.source_id||p.model_definition_sha256!==digest||p.receipt_hash!==f.receiptHash
      ||p.precision_basis!=='DECLARED'||p.conclusion!=='PASSED'||typeof p.run_id!=='string'||!reconciliationService.currentGraphReceipt(task,p)) return null;

  const {industrialQuantityService}=require('../industrial-quantity-service') as typeof import('../industrial-quantity-service');
  const codes=new Set<string>();
  let unit:string|undefined;
  for(const [i,v] of def.variables.entries()) {
    const code=v.field_code;
    if(!code||codes.has(code)||!finite(measured[code])||original.current_values[code]!==measured[code]) return null;
    const u=units.get(code);
    if(!u||unit!==undefined&&u!==unit) return null;
    unit=u; codes.add(code);
    const q=industrialQuantityService.fromField(code,measured[code],u,db);
    const zero=industrialQuantityService.fromField(code,0,u,db);
    if(q.baseUnit!==def.base_unit||zero.baseUnit!==def.base_unit||zero.value!==0||q.value!==f.y[i]) return null;
  }
  const byId=new Map(def.variables.map(v=>[v.term_id,v.field_code]));
  for(const eq of def.equations) for(const t of eq.terms) if(!t.field_code||byId.get(t.term_id)!==t.field_code) return null;
  const rows=def.equations.map(eq=>eq.terms.map(t=>({code:t.field_code!,sign:t.coefficient})));
  const plan=balanceFormula(rows,measured,original.mv_whitelist,original.operation==='REVERSE');
  if(!plan||plan.fields.length!==codes.size||plan.fields.some(k=>!codes.has(k))) return null;
  const converted={...c,expression:plan.ast,scope:{...c.scope,field_codes:plan.fields},
    metadata:{...c.metadata,source_set_sha256:base,graph_receipt:f.receiptHash,graph_run:p.run_id,graph_translation:'EXACT_SUM_V1'}};
  return {set:withConstraintSetHash({...body,constraints:body.constraints.map(item=>item===c?converted:item)}),
    physical:plan.physical};
}
