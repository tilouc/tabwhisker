// the neutral shapes every part of the extension speaks. the provider adapters
// in src/llm translate these into whatever each api wants, so nothing outside
// that folder has to know one provider from another.

export const PROVIDERS = ['chrome-ai', 'anthropic', 'openai', 'google', 'custom'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export interface TextPart {
  kind: 'text';
  text: string;
}

export type Part = TextPart;

export interface Turn {
  role: 'user' | 'assistant';
  parts: Part[];
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** anthropic only; left out by the providers that do not report it. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** what a provider adapter emits while an answer is being produced. */
export type StreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason?: string }
  | { type: 'error'; message: string };

export interface StructuredOutputSchema {
  name: string;
  schema: Record<string, unknown>;
}

export interface Request {
  provider: ProviderId;
  model: string;
  apiKey: string;
  /** optional OpenAI-compatible endpoint base URL (used by `custom`, e.g. Ollama/OpenRouter/Groq). */
  baseUrl?: string;
  system: string;
  turns: Turn[];
  maxTokens: number;
  /** optional strict JSON Schema structured output (used by the agent in prompt 14). */
  jsonSchema?: StructuredOutputSchema;
  signal?: AbortSignal;
}

export function textPart(text: string): TextPart {
  return { kind: 'text', text };
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}
