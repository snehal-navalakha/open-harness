import type { ChatMessage, StreamChunk, ToolDefinition } from "../types/index.js";

export interface CompletionRequest {
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly name: string;
  stream(req: CompletionRequest): AsyncGenerator<StreamChunk, void, unknown>;
}

interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
}

const PRICING_TABLE: Array<[RegExp, ModelPricing]> = [
  [/claude-opus-4/i, { inputPerMillion: 15, outputPerMillion: 75 }],
  [/claude-sonnet-4|claude-3-7-sonnet|claude-3-5-sonnet/i, { inputPerMillion: 3, outputPerMillion: 15 }],
  [/claude-3-5-haiku|claude-haiku/i, { inputPerMillion: 0.8, outputPerMillion: 4 }],
  [/gpt-4\.1-mini|gpt-4o-mini/i, { inputPerMillion: 0.15, outputPerMillion: 0.6 }],
  [/gpt-4\.1|gpt-4o|codex/i, { inputPerMillion: 2.5, outputPerMillion: 10 }],
  [/o3-mini|o4-mini/i, { inputPerMillion: 1.1, outputPerMillion: 4.4 }],
  [/o1|o3/i, { inputPerMillion: 10, outputPerMillion: 40 }],
  [/gemini-2\.5-pro/i, { inputPerMillion: 1.25, outputPerMillion: 10 }],
  [/gemini-2\.5-flash|gemini-2\.0-flash/i, { inputPerMillion: 0.15, outputPerMillion: 0.6 }],
  [/mock/i, { inputPerMillion: 0, outputPerMillion: 0 }],
];

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  for (const [pattern, pricing] of PRICING_TABLE) {
    if (pattern.test(model)) {
      return (inputTokens * pricing.inputPerMillion + outputTokens * pricing.outputPerMillion) / 1_000_000;
    }
  }
  return (inputTokens * 2 + outputTokens * 8) / 1_000_000;
}

export async function* parseSSEStream(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";

      for (const part of parts) {
        let eventName: string | undefined;
        const dataLines: string[] = [];
        for (const line of part.split(/\r?\n/)) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join("\n") };
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function safeJsonParse(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    return { _raw: raw };
  }
}
