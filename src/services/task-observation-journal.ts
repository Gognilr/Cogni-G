/**
 * 04-C. Internal service only. No renderer-supplied actor, execution, time,
 * approval, value or forecast. No connection to task inputs or model admission.
 * The product adapter awaits the ordered migration and reviewer policy.
 */
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { assessTaskObservation } from './task-observation-attribution';

const ref = z.string().min(1).max(256).refine(v => v.trim() === v);
const id = z.number().int().positive().safe();
const key = { taskId:id, executionId:id, sampleId:ref, targetField:ref, requestId:ref };
const source = { lineageId:ref, sourceRecordId:ref };
const command = z.discriminatedUnion('action', [
  z.object({ ...key, ...source, action:z.literal('APPEND'), parent:z.null() }).strict(),
  z.object({ ...key, ...source, action:z.literal('CORRECT'), parent:ref, reason:ref }).strict(),
  z.object({ ...key, action:z.literal('REVOKE'), parent:ref, reason:ref }).strict(),
]);
type Request = z.infer<typeof command>;
type Evidence = Parameters<typeof assessTaskObservation>;
type Check = ReturnType<typeof assessTaskObservation>;
type Position = {
  id:string; stream:string; requestId:string; requestHash:string; frozenHash:string;
  previous:string | null; revision:number; actorId:number; registeredAt:string;
  action:Request['action']; reason:string | null;
};
type Item = Position & {
  observation:null | {
    fact:Evidence[1]; result:Exclude<Check,{state:'PENDING'}>; forecastHash:string | null;
  };
};
type Receipt =
  | { state:'PENDING'; reason:string }
  | { state:'RECORDED'|'REPLAYED'; eventId:string; revision:number; current:boolean;
      attribution:'MATCHED'|'MEASUREMENT_ONLY'|'REVOKED' };
interface Tx {
  /** Authorize the live session for this action AND all referenced records on
   * each call including retries. Throw on unreadable/denied; no caller flags. */
  authorize(request:Readonly<Request>): { allowed:true; actorId:number };
  context(request:Readonly<Request>): {
    frozen:Evidence[0]; forecastDigest:string | null; candidates:Evidence[2];
    inputsFrozen:true; confirmedBatch:true; archived:false;
  };
  /** Only a currently authorized, verified original; never an IPC payload. */
  measurement(lineageId:string,sourceRecordId:string): Omit<Evidence[1],'registeredAt'> | null;
  byRequest(stream:string,requestId:string): Item | null;
  head(stream:string):Item | null;
  previouslyUsed(stream:string,lineageId:string):boolean;
  /** Enforce unique request and version, immutable body and compare-and-swap
   * on previous under the same writer lock. Do not treat lost writes as OK. */
  appendIfCurrent(item:Readonly<Item>): boolean;
  audit(receipt:ReviewAudit):void;
  /** Read the actual stored audit in this same transaction, not an input echo. */
  auditFor(eventId:string):ReviewAudit | null;
}
export interface ObservationJournal {
  /** Synchronous write transaction including authorization, fact resolution,
   * insert and audit. Any thrown error MUST roll back all writes. */
  immediate<T>(run:(tx:Tx)=>T):T;
}
function fail(code:string):never { throw new Error('OBSERVATION_'+code); }
// The request is only an idempotency key. Bind the server-resolved observation,
// including its registration time and original match, to the separate audit entry.
function digestEvent(item:Item):string {
  return contentSha256(['task-observation-event.v1',item]);
}
function paired(item:Item,audit:ReviewAudit|null):boolean {
  return !!audit && audit.id===item.id && audit.actorId===item.actorId && audit.action===item.action &&
    audit.requestHash===item.requestHash && audit.revision===item.revision && audit.eventHash===digestEvent(item);
}
function receipt(item:Item, current:boolean, replay:boolean):Receipt {
  return {state:replay?'REPLAYED':'RECORDED', eventId:item.id, revision:item.revision,
    current,attribution:item.observation?.result.state ?? 'REVOKED'};
}
export function recordTaskObservation(port:ObservationJournal, raw:unknown):Receipt {
  const cmd = command.safeParse(raw);
  if (!cmd.success) return fail('INVALID_REQUEST');
  const req = Object.freeze(cmd.data);
  return port.immediate((tx):Receipt => {
    const actor = tx.authorize(req);
    if (actor?.allowed!==true || !id.safeParse(actor.actorId).success) return fail('FORBIDDEN');
    const ctx = tx.context(req);
    const f = ctx?.frozen;
    if (!f || ctx.inputsFrozen!==true || ctx.archived!==false || ctx.confirmedBatch!==true ||
        f.confirmed!==true || f.taskId!==req.taskId || f.executionId!==req.executionId ||
        f.sampleId!==req.sampleId || f.targetField!==req.targetField) return fail('SCOPE');
    const stream = contentSha256([req.taskId,req.executionId,req.sampleId,req.targetField]);
    const frozenHash = contentSha256([f,ctx.forecastDigest]);
    const requestHash = contentSha256([stream,frozenHash,actor.actorId,req]);
    const head = tx.head(stream);
    // Only an explicit null represents a successful "not found". Do not
    // convert an incomplete adapter response into permission to append.
    if (head!==null && (!head || typeof head!=='object' || Array.isArray(head))) return fail('UNCONFIRMED');
    if (head && (head.stream!==stream || head.frozenHash!==frozenHash)) return fail('FROZEN_CONTEXT_CHANGED');
    if (head && !paired(head,tx.auditFor(head.id))) return fail('UNCONFIRMED');
    const prior = tx.byRequest(stream,req.requestId);
    if (prior!==null && (!prior || typeof prior!=='object' || Array.isArray(prior))) return fail('UNCONFIRMED');
    if (prior) {
      if (!head || prior.stream!==stream || prior.requestHash!==requestHash ||
          prior.actorId!==actor.actorId || prior.revision>head.revision) return fail('IDEMPOTENCY_CONFLICT');
      if (prior.requestId!==req.requestId || prior.frozenHash!==frozenHash ||
          !paired(prior,tx.auditFor(prior.id)) || (prior.revision===head.revision && digestEvent(prior)!==digestEvent(head))) {
        return fail('UNCONFIRMED');
      }
      // Return the original event, not the latest one. Not a current approval.
      return receipt(prior,prior.id===head.id,true);
    }
    if ((head?.id ?? null)!==req.parent) return fail('STALE_REVISION');
    if (head?.action==='REVOKE') return fail('REVOKED');
    const registeredAt = new Date().toISOString();
    if (head && registeredAt<head.registeredAt) return fail('CLOCK_REGRESSION');
    let observation: Item['observation'] = null;
    if (req.action!=='REVOKE') {
      const row = tx.measurement(req.lineageId,req.sourceRecordId);
      if (!row || row.lineageId!==req.lineageId || row.sourceRecordId!==req.sourceRecordId) {
        return {state:'PENDING',reason:'SOURCE'};
      }
      const fact = { ...row,registeredAt };
      const checked = assessTaskObservation(f,fact,ctx.candidates);
      if (checked.state==='PENDING') return checked;
      const used = tx.previouslyUsed(stream,fact.lineageId);
      if (used===true) return fail('DUPLICATE_SOURCE');
      if (used!==false) return fail('UNCONFIRMED');
      if (head && head.observation?.fact.sampledAt!==fact.sampledAt) return fail('SAMPLE_CHANGED');
      let result: NonNullable<Item['observation']>['result'] = checked;
      if (checked.state==='MATCHED') {
        const original = ctx.candidates.find(c=>c.id===checked.forecastId);
        if (!original || !ctx.forecastDigest || contentSha256(original)!==ctx.forecastDigest) {
          result = {state:'MEASUREMENT_ONLY',lineageId:fact.lineageId,reason:'FORECAST_MISMATCH'};
        }
      }
      observation = {fact,result,forecastHash:result.state==='MATCHED'?ctx.forecastDigest:null};
    }
    const item:Item = {
      stream,id:randomUUID(),requestId:req.requestId,requestHash,frozenHash,actorId:actor.actorId,
      registeredAt,previous:req.parent,revision:(head?.revision ?? 0)+1,action:req.action,
      reason:req.action==='APPEND'?null:req.reason,observation,
    };
    const eventHash = digestEvent(item);
    if (tx.appendIfCurrent(item)!==true) return fail('STALE_REVISION');
    if (eventHash!==digestEvent(item)) return fail('CONTENT_CHANGED');
    tx.audit({actorId:item.actorId,action:item.action,id:item.id,revision:item.revision,requestHash,eventHash});
    // An adapter's success flag is not a commit receipt. A lost/replaced write
    // or a silent audit failure must throw before the immediate transaction commits.
    const saved = tx.byRequest(stream,req.requestId);
    const latest = tx.head(stream);
    if (!saved || !latest || digestEvent(saved)!==eventHash || digestEvent(latest)!==eventHash ||
        !paired(saved,tx.auditFor(saved.id))) return fail('UNCONFIRMED');
    return receipt(saved,true,false);
  });
}

/** 04-E: current projection, NOT a historical replay, outcome judgement or training input.
 * The adapter owns a consistent read snapshot. Authorize before fetching any event;
 * source and forecast resolution must separately enforce their own read rights.
 * A denied or broken authorization throws; it is never treated as an empty stream. */
const selection = z.object({
  taskId:id, executionId:id, sampleId:ref, targetField:ref,
}).strict();
type Selection = z.infer<typeof selection>;
type ReviewAudit = Pick<Item,'actorId'|'action'|'id'|'revision'|'requestHash'> & {eventHash:string};
interface ReviewView {
  authorizeRead(sel:Readonly<Selection>): { allowed:true; actorId:number };
  context(sel:Readonly<Selection>): ReturnType<Tx['context']>;
  history(stream:string): readonly Item[];
  head: Tx['head'];
  auditFor(eventId:string): ReviewAudit | null;
  measurement: Tx['measurement'];
}
export interface ObservationReadPort {
  snapshot<T>(read:(view:ReviewView)=>T):T;
}
type EvidencePosition = { eventId:string; revision:number };
type CurrentObservation =
  | { state:'EMPTY' }
  | { state:'PENDING'; reason:'SCOPE'|'HISTORY'|'SOURCE' }
  | ({ state:'REVOKED' } & EvidencePosition)
  | ({ state:'OBSERVED'; field:string; unit:string; value:number; sampledAt:string;
       availableAt:string; registeredAt:string;
       forecast:null | { id:string; predicted:number; absoluteError:number } } & EvidencePosition);

export function readCurrentTaskObservation(port:ObservationReadPort, raw:unknown): CurrentObservation {
  const parsed = selection.safeParse(raw);
  if (!parsed.success) return fail('INVALID_REQUEST');
  const sel = Object.freeze(parsed.data);
  return port.snapshot((view):CurrentObservation => {
    const actor = view.authorizeRead(sel);
    if (actor?.allowed!==true || !id.safeParse(actor.actorId).success) return fail('FORBIDDEN');
    const ctx = view.context(sel), f = ctx?.frozen;
    if (!f || ctx.inputsFrozen!==true || ctx.archived!==false || ctx.confirmedBatch!==true ||
        f.confirmed!==true || f.taskId!==sel.taskId || f.executionId!==sel.executionId ||
        f.sampleId!==sel.sampleId || f.targetField!==sel.targetField) return {state:'PENDING',reason:'SCOPE'};
    const stream = contentSha256([sel.taskId,sel.executionId,sel.sampleId,sel.targetField]);
    const frozenHash = contentSha256([f,ctx.forecastDigest]);
    const history = view.history(stream), head = view.head(stream);
    const invalid = {state:'PENDING',reason:'HISTORY'} as const;
    if (!Array.isArray(history)) return invalid;
    if (head===null && history.length===0) return {state:'EMPTY'};
    if (!head || !history.length || head.revision!==history.length ||
        contentSha256(head)!==contentSha256(history[history.length-1])) return invalid;
    const ids = new Set<string>(), requests = new Set<string>(), sources = new Set<string>();
    let last:Item|null = null;
    for (const event of history) {
      if (!event || event.stream!==stream || event.frozenHash!==frozenHash ||
          event.revision!==ids.size+1 || !ref.safeParse(event.id).success || ids.has(event.id) ||
          !id.safeParse(event.actorId).success || requests.has(event.requestId) ||
          event.previous!==(last?.id??null) || last?.action==='REVOKE' ||
          (last===null)!==(event.action==='APPEND') ||
          typeof event.registeredAt!=='string' || !Number.isFinite(Date.parse(event.registeredAt)) ||
          new Date(event.registeredAt).toISOString()!==event.registeredAt ||
          (last && event.registeredAt<last.registeredAt)) return invalid;
      const observed = event.observation;
      const fact = observed?.fact;
      if (event.action==='REVOKE') {
        if (observed!==null) return invalid;
      } else {
        if (!fact || sources.has(fact.lineageId) || fact.registeredAt!==event.registeredAt ||
            (last && fact.sampledAt!==last.observation?.fact.sampledAt)) return invalid;
        sources.add(fact.lineageId);
      }
      const request = command.safeParse({
        ...sel,requestId:event.requestId,action:event.action,parent:event.previous,
        ...(event.action==='APPEND'?{}:{reason:event.reason}),
        ...(fact?{lineageId:fact.lineageId,sourceRecordId:fact.sourceRecordId}:{}),
      });
      if (!request.success || (event.action==='APPEND' && event.reason!==null) ||
          contentSha256([stream,frozenHash,event.actorId,request.data])!==event.requestHash) return invalid;
      if (!paired(event,view.auditFor(event.id))) return invalid;
      ids.add(event.id); requests.add(event.requestId); last=event;
    }
    const position = {eventId:head.id,revision:head.revision};
    if (head.action==='REVOKE') return {state:'REVOKED',...position};
    const observation = head.observation;
    if (!observation) return invalid;
    const fact = observation.fact;
    const live = view.measurement(fact.lineageId,fact.sourceRecordId);
    if (!live || contentSha256({...live,registeredAt:head.registeredAt})!==contentSha256(fact)) {
      return {state:'PENDING',reason:'SOURCE'};
    }
    const checked = assessTaskObservation(f,fact,ctx.candidates);
    if (checked.state==='PENDING') return {state:'PENDING',reason:'SOURCE'};
    const result: CurrentObservation = {
      state:'OBSERVED', ...position, field:fact.targetField,unit:fact.unit,value:fact.value,
      sampledAt:fact.sampledAt,availableAt:fact.availableAt,registeredAt:fact.registeredAt,forecast:null,
    };
    // A later forecast or current model cannot complete an initially absent match.
    if (checked.state==='MATCHED' && observation.result.state==='MATCHED' &&
        checked.forecastId===observation.result.forecastId && observation.forecastHash===ctx.forecastDigest) {
      const original=ctx.candidates.find(c=>c.id===checked.forecastId);
      if (original && contentSha256(original)===ctx.forecastDigest) {
        const absoluteError = Math.abs(fact.value-original.value);
        if (Number.isFinite(absoluteError)) result.forecast={id:original.id,predicted:original.value,absoluteError};
      }
    }
    return result;
  });
}
