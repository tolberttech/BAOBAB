import type { ChatMessage, ProviderConfig, ToolCall } from '@baobab/protocol';

export interface ToolSpec { name: string; description: string; parameters: { type: 'object'; properties?: Record<string, { type?: string }>; required?: string[]; [key: string]: unknown } }
export interface TokenUsage { inputTokens: number; outputTokens: number; estimated: boolean; costUsd?: number }
export interface CompletionRequest {
  config: ProviderConfig; apiKey: string | null; system: string; messages: ChatMessage[]; tools: ToolSpec[];
  signal: AbortSignal; onText: (text: string) => void;
}
export interface Completion {
  message: Extract<ChatMessage, { role: 'assistant' }>;
  /** Tool calls may run only when this is 'tools': any other stop can leave a call cut off in the middle. */
  stop: 'end' | 'tools' | 'length' | 'refusal';
  usage: TokenUsage;
}
export interface Adapter {
  complete(request: CompletionRequest): Promise<Completion>;
  models(config: ProviderConfig, apiKey: string | null): Promise<string[]>;
}
/** Marks tool input that was not valid JSON, so it fails validation and the model is told, instead of being run. */
export const invalidInput = (raw: string): ToolCall['input'] => ({ __invalid_json: raw.slice(0, 2000) });
/** Used only when a provider does not report its own count; shown as an estimate. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
