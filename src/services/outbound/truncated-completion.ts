import type { CompletionShape, executeHttpAttempt } from './http-transport';
import type { V2ResponsePayload } from '../v2-protocol-adapter';
type HttpAttemptResult = Awaited<ReturnType<typeof executeHttpAttempt>>;

export function completionAuditDetail(payload: V2ResponsePayload | null, shape: CompletionShape | undefined, count: number) {
  const truncated = payload?.truncated === true || shape?.finishReason === 'length';
  if (payload && truncated) Object.assign(payload,{truncated:true,salvaged_count:count,finish_reason:shape?.finishReason ?? payload.finish_reason ?? null});
  return {completion_state:truncated?'partial_success':'success',truncated,salvaged_count:truncated?count:0,
    finish_reason:shape?.finishReason ?? null,usage:shape?.usage ?? null};
}

/** 推理型截断至多重试一次；预算门/确认门仍由正式调用路径提供。失败保留已取得的部分结果。 */
export async function retryTruncatedCompletion(input: {
  attempt: HttpAttemptResult; reasoning: boolean; body: string; maxTokens: number;
  allowed: (body: string, maxTokens: number) => boolean;
  execute: (body: string) => Promise<HttpAttemptResult>;
}): Promise<HttpAttemptResult> {
  if (!input.reasoning || !input.attempt.ok || input.attempt.completion.finishReason!=='length') return input.attempt;
  const maxTokens=Math.max(16384,input.maxTokens*2);
  const body=JSON.stringify({...JSON.parse(input.body),max_tokens:maxTokens});
  if (!input.allowed(body,maxTokens)) return input.attempt;
  try {
    const retry=await input.execute(body);
    if (retry.ok && (retry.completion.finishReason!=='length' || retry.completion.contentChars>=input.attempt.completion.contentChars)) return retry;
  } catch { /* 保留已收到的部分结果；正式传输包装器负责取消/拒发审计。 */ }
  return input.attempt;
}
