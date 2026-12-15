import { record, finite, KINDS, type Kind } from '../background-evidence/contracts';
import { ENRICHMENT_BLOCK_KEYS } from '../analysis-enrichment-kinds';

type PreviewRow = Record<string, string|number|boolean>;
export type AnalysisPreviewEvidence = Partial<Record<Kind,PreviewRow[]>>;
export interface AnalysisWireProof { evidence:AnalysisPreviewEvidence; trustedUserText:string }

const alias=(x:unknown)=>typeof x==='string'&&/^F_[0-9A-F]{20}$/i.test(x);
function safe(kind:Kind,r:unknown):r is PreviewRow {
  if(!record(r)) return false;
  const exact=(keys:string[])=>keys.length===Object.keys(r).length&&keys.every(k=>Object.hasOwn(r,k));
  if(kind==='similar_batches') return exact(['count'])&&finite(r.count)&&Number.isInteger(r.count)&&r.count>=1&&r.count<=5;
  if(!alias(r.field)) return false;
  switch(kind) {
    case 'reverse_range': return exact(['field','low','high','status'])&&finite(r.low)&&finite(r.high)&&r.low<=r.high&&r.status==='REACHABLE';
    case 'sampling_gap': return exact(['field','summary'])&&(r.summary==='高端工况样本稀疏'||r.summary==='低端工况样本稀疏');
    case 'local_gain': return exact(['field','target','direction','level'])&&alias(r.target)&&r.target!==r.field&&
      (r.direction==='POSITIVE'||r.direction==='NEGATIVE')&&(r.level==='HIGH'||r.level==='MEDIUM'||r.level==='LOW');
    case 'root_cause': return exact(['field','symptom','weak','claim'])&&alias(r.symptom)&&r.symptom!==r.field&&
      typeof r.weak==='boolean'&&r.claim==='HYPOTHESIS';
  }
}
function extract(json:string) {
  const obj:unknown=JSON.parse(json);
  if (!record(obj)) return;
  const out:AnalysisPreviewEvidence={};
  for (const kind of KINDS) {
    const v=obj[ENRICHMENT_BLOCK_KEYS[kind]];
    if (v===undefined) continue;
    if(!Array.isArray(v)||!v.length||v.length>64||!v.every(r=>safe(kind,r))) return;
    out[kind]=v;
  }
  return Object.keys(out).length?out:undefined;
}

// C2 metadata must come from this final budgeted, projected request, not
// conversation text, an old proof, a tool turn or a second read of local data.
export function bindAnalysisPreview(contextJson:string,userContent:string,project:(text:string)=>string):AnalysisWireProof|undefined {
  try {
    const evidence=extract(contextJson);
    if (!evidence||!userContent||JSON.stringify(evidence)!==JSON.stringify(extract(project(contextJson)))) return;
    const trustedUserText=project(userContent);
    if(!trustedUserText.includes(project(contextJson))) return;
    return {evidence,trustedUserText};
  } catch { return; }
}
export function analysisPreviewForWire(proof:AnalysisWireProof|undefined,body:string,route:'direct'|'cdp',canSend:boolean) {
  if(!canSend||!proof?.trustedUserText) return;
  try {
    const request=JSON.parse(body);
    const messages=route==='cdp'?request.request?.messages:request.messages;
    if(!Array.isArray(messages)) return;
    const first=messages.find((m:{role?:string})=>m?.role!=='system');
    if(first?.role==='user'&&typeof first.content==='string'&&first.content===proof.trustedUserText) return proof.evidence;
  } catch { return; }
}
