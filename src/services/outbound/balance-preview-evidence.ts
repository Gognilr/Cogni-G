/** Read-only C2 presentation metadata. The real approved request still signs exact wire bytes. */
export interface BalancePreviewEvidence {
  conclusion: 'PASSED'|'INSTRUMENT_SUSPECT'|'PROCESS_IMBALANCE'|'NOT_OBSERVABLE';
  precision_basis: 'DECLARED'|'DEFAULT_ADVISORY';
  suspect_points: string[];
  imbalance_ratio_pct?: number;
}
export interface BalanceWireProof { evidence: BalancePreviewEvidence; trustedUserText: string }
function read(value: unknown): BalancePreviewEvidence|undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const v=value as Record<string,unknown>;
  // M8/C5 prune empty arrays. An absent list means no wire aliases, not a new fact.
  const points = Object.prototype.hasOwnProperty.call(v,'suspect_points') ? v.suspect_points : [];
  if (Object.keys(v).some(k=>!['conclusion','precision_basis','suspect_points','imbalance_ratio_pct'].includes(k))
    || !['PASSED','INSTRUMENT_SUSPECT','PROCESS_IMBALANCE','NOT_OBSERVABLE'].includes(String(v.conclusion))
    || !['DECLARED','DEFAULT_ADVISORY'].includes(String(v.precision_basis))
    || !Array.isArray(points) || points.some(s=>typeof s!=='string'||!/^F_[0-9A-F]{20}$/i.test(s))) return;
  if ('imbalance_ratio_pct' in v && !(typeof v.imbalance_ratio_pct==='number' && Number.isFinite(v.imbalance_ratio_pct)
    && v.imbalance_ratio_pct>=0 && v.imbalance_ratio_pct<=100)) return;
  return {conclusion:v.conclusion as BalancePreviewEvidence['conclusion'],precision_basis:v.precision_basis as BalancePreviewEvidence['precision_basis'],
    suspect_points:[...points],...('imbalance_ratio_pct' in v?{imbalance_ratio_pct:v.imbalance_ratio_pct as number}:{})};
}

/** Only called with the final budgeted C5 JSON and userContent built from THIS object.
 * Never recover evidence from a fenced prompt, local task data, previous request or tool text. */
export function bindBalancePreview(contextJson:string, userContent:string, project:(text:string)=>string):BalanceWireProof|undefined {
  try {
    const raw=read(JSON.parse(contextJson).material_balance_evidence);
    if (!raw || !userContent) return;
    const transformed=read(JSON.parse(project(contextJson)).material_balance_evidence);
    if (!transformed || JSON.stringify(raw)!==JSON.stringify(transformed)) return;
    return {evidence:raw,trustedUserText:project(userContent)};
  } catch { return; }
}
export function balancePreviewForWire(proof:BalanceWireProof|undefined,body:string,route:'direct'|'cdp',canSend:boolean):BalancePreviewEvidence|undefined {
  if(!canSend || !proof?.trustedUserText) return;
  try {
    const request=JSON.parse(body);
    const messages=route==='cdp'?request.request?.messages:request.messages;
    if(!Array.isArray(messages)) return;
    const first=messages.find((m: {role?:string})=>m?.role!=='system');
    if(first?.role!=='user' || typeof first.content!=='string') return;
    // Later rounds may append diagnostics AFTER the original composed user message.
    // No substring search: a copied marker in a template, new turn, faux tool or system message cannot qualify.
    if(first.content===proof.trustedUserText || first.content.startsWith(proof.trustedUserText+'\n\n')) return proof.evidence;
    return;
  } catch { return; }
}
