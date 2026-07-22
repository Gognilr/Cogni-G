/**
 * Provider HTTP protocol adapter.
 *
 * The application stores one logical chat configuration, but Anthropic's
 * native /v1/messages API is not OpenAI wire-compatible: authentication,
 * the system prompt position, and SSE deltas all differ.  Keep those wire
 * differences in one place so every formal-call path uses the same contract.
 */

export type ProviderWireConfig = {
  endpoint_url: string;
  api_key?: string;
  vendor?: string;
  model_type?: string;
};

export type ProviderChatMessage = {
  role: string;
  content: string;
};

export type ProviderRequestOptions = {
  model: string;
  messages: ProviderChatMessage[];
  maxTokens: number;
  temperature?: number;
  stream?: boolean;
};

export function isAnthropicNative(config: ProviderWireConfig): boolean {
  const vendorFromModel = String(config.model_type || '').split(':', 1)[0].toLowerCase();
  const vendor = String(config.vendor || vendorFromModel).toLowerCase();
  const endpoint = String(config.endpoint_url || '');
  return vendor === 'anthropic' || /\/v1\/messages(?:[/?#]|$)/i.test(endpoint);
}

export function buildProviderHeaders(config: ProviderWireConfig): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!config.api_key) return headers;
  if (isAnthropicNative(config)) {
    headers['x-api-key'] = config.api_key;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.Authorization = `Bearer ${config.api_key}`;
  }
  return headers;
}

function normalizeAnthropicMessages(messages: ProviderChatMessage[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  const normalized: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role: 'user' | 'assistant' = message.role === 'assistant' ? 'assistant' : 'user';
    const previous = normalized[normalized.length - 1];
    if (previous?.role === role) {
      previous.content += `\n\n${message.content}`;
    } else {
      normalized.push({ role, content: message.content });
    }
  }
  return normalized;
}

export function buildProviderRequestBody(config: ProviderWireConfig, options: ProviderRequestOptions): string {
  if (!isAnthropicNative(config)) {
    return JSON.stringify({
      model: options.model,
      messages: options.messages,
      max_tokens: options.maxTokens,
      ...(options.temperature == null ? {} : { temperature: options.temperature }),
      ...(options.stream == null ? {} : { stream: options.stream }),
    });
  }

  const system = options.messages
    .filter(message => message.role === 'system')
    .map(message => message.content)
    .filter(Boolean)
    .join('\n\n');
  const body: Record<string, unknown> = {
    model: options.model,
    max_tokens: options.maxTokens,
    messages: normalizeAnthropicMessages(options.messages),
  };
  if (system) body.system = system;
  if (options.temperature != null) body.temperature = options.temperature;
  if (options.stream != null) body.stream = options.stream;
  return JSON.stringify(body);
}

/** Normalize native non-stream responses to the OpenAI-compatible envelope used internally. */
export function normalizeProviderResponseText(responseText: string): string {
  try {
    const parsed = JSON.parse(responseText) as Record<string, unknown>;
    if (Array.isArray(parsed.choices)) return responseText;
    const content = parsed.content as Array<{ type?: string; text?: string }> | undefined;
    if (!Array.isArray(content)) return responseText;
    const text = content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text as string)
      .join('');
    return JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] });
  } catch {
    return responseText;
  }
}
