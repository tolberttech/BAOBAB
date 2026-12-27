import type { ProviderPreset } from '@baobab/protocol';

export interface FullPreset extends ProviderPreset {
  maxOutputTokens: number;
  /** How much conversation to send. Smaller is cheaper and faster on a slow connection. */
  contextChars: number;
  /** Hard limits the service enforces. */
  limits?: { messages: number; messageChars: number };
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  streamUsage?: boolean;
  extraBody?: Record<string, unknown>;
}

/** Model names are not listed here: they are read from the service, so they never go stale. */
export const PRESETS: FullPreset[] = [
  {
    id: 'grandpa', label: 'Grandpa AI', kind: 'openai', baseUrl: 'https://libgrandpaai.com/v1', defaultModel: 'grandpa-ai', toolStyle: 'text', needsKey: true,
    keyUrl: 'https://libgrandpaai.com/get-key.html', note: 'Tolbert Innovation Hub’s own service.',
    maxOutputTokens: 8192, contextChars: 88_000, limits: { messages: 78, messageChars: 31_000 }, extraBody: { grandpa: { mode: 'code' } },
  },
  { id: 'openai', label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', toolStyle: 'native', needsKey: true, keyUrl: 'https://platform.openai.com/api-keys', maxOutputTokens: 32_000, contextChars: 400_000, maxTokensField: 'max_completion_tokens', streamUsage: true },
  { id: 'anthropic', label: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', toolStyle: 'native', needsKey: true, keyUrl: 'https://platform.claude.com/settings/keys', maxOutputTokens: 32_000, contextChars: 400_000 },
  { id: 'openrouter', label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', toolStyle: 'native', needsKey: true, keyUrl: 'https://openrouter.ai/keys', note: 'Many models behind one key, some of them free.', maxOutputTokens: 16_000, contextChars: 200_000, streamUsage: true },
  { id: 'ollama', label: 'Ollama (on this computer)', kind: 'openai', baseUrl: 'http://localhost:11434/v1', toolStyle: 'native', needsKey: false, keyUrl: 'https://ollama.com', note: 'Free and works offline once a model is downloaded. Needs a capable computer.', maxOutputTokens: 8192, contextChars: 48_000, streamUsage: true },
  { id: 'custom', label: 'Other OpenAI-compatible service', kind: 'openai', baseUrl: '', toolStyle: 'native', needsKey: false, maxOutputTokens: 8192, contextChars: 100_000 },
];
export const presetOf = (id: string): FullPreset => PRESETS.find((p) => p.id === id) ?? PRESETS[PRESETS.length - 1]!;
