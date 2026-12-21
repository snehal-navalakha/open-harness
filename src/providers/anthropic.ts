import type { ChatMessage, StreamChunk, ToolDefinition } from "../types/index.js";
import { estimateCostUsd, parseSSEStream, safeJsonParse, type CompletionRequest, type LLMProvider } from "./base.js";

export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(opts: { apiKey?: string; baseUrl?: string } = {}) {
    this.apiKey = opts.apiKey || process.env.ANTHROPIC_API_KEY || "";
    this.baseUrl = (opts.baseUrl || "https://api.anthropic.com").replace(/\/$/, "");
  }

  async *stream(req: CompletionRequest): AsyncGenerator<StreamChunk, void, unknown> {
    if (!this.apiKey) {
      throw new Error("ANTHROPIC_API_KEY is required for the anthropic provider.");
    }

    const anthropicMessages = convertMessages(req.messages);
    const anthropicTools = req.tools.map((t: ToolDefinition) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));

    const payload: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxOutputTokens ?? 8192,
      temperature: req.temperature ?? 0.1,
      system: [
        {
          type: "text",
          text: req.systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: anthropicMessages,
      stream: true,
    };

    if (anthropicTools.length > 0) {
      payload.tools = anthropicTools;
    }

    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(payload),
      signal: req.signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`Anthropic API error (${res.status}): ${errText}`);
    }

    const activeTools = new Map<number, { id: string; name: string; json: string }>();
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let stopReason = "end_turn";

    for await (const evt of parseSSEStream(res.body)) {
      if (!evt.data || evt.data === "[DONE]") continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(evt.data) as Record<string, unknown>;
      } catch {
        continue;
      }

      const type = parsed.type as string;
      if (type === "message_start") {
        const msg = parsed.message as Record<string, unknown> | undefined;
        const usage = msg?.usage as Record<string, number> | undefined;
        if (usage) {
          inputTokens += usage.input_tokens ?? 0;
          cacheReadTokens += usage.cache_read_input_tokens ?? 0;
          cacheWriteTokens += usage.cache_creation_input_tokens ?? 0;
        }
      } else if (type === "content_block_start") {
        const idx = parsed.index as number;
        const block = parsed.content_block as Record<string, unknown>;
        if (block?.type === "tool_use") {
          activeTools.set(idx, {
            id: String(block.id ?? `call_${idx}`),
            name: String(block.name ?? ""),
            json: "",
          });
        }
      } else if (type === "content_block_delta") {
        const idx = parsed.index as number;
        const delta = parsed.delta as Record<string, unknown>;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          yield { type: "text", text: delta.text };
        } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          yield { type: "thinking", thinking: delta.thinking };
        } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const entry = activeTools.get(idx);
          if (entry) entry.json += delta.partial_json;
        }
      } else if (type === "content_block_stop") {
        const idx = parsed.index as number;
        const entry = activeTools.get(idx);
        if (entry) {
          activeTools.delete(idx);
          yield {
            type: "tool_call",
            toolCall: {
              id: entry.id,
              name: entry.name,
              arguments: safeJsonParse(entry.json),
            },
          };
        }
      } else if (type === "message_delta") {
        const delta = parsed.delta as Record<string, unknown> | undefined;
        if (typeof delta?.stop_reason === "string") {
          stopReason = delta.stop_reason;
        }
        const usage = parsed.usage as Record<string, number> | undefined;
        if (usage?.output_tokens) {
          outputTokens += usage.output_tokens;
        }
      }
    }

    yield {
      type: "usage",
      usage: {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        estimatedCostUsd: estimateCostUsd(req.model, inputTokens, outputTokens),
      },
    };
    yield { type: "done", stopReason };
  }
}

function convertMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === "system") continue;

    if (msg.role === "user") {
      result.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) {
        blocks.push({ type: "text", text: msg.content });
      }
      if (msg.toolCalls?.length) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: tc.arguments,
          });
        }
      }
      if (blocks.length > 0) {
        result.push({ role: "assistant", content: blocks });
      }
    } else if (msg.role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: msg.toolCallId ?? "unknown",
        content: msg.content,
        is_error: Boolean(msg.isError),
      };
      const prev = result[result.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        (prev.content as Array<Record<string, unknown>>).push(block);
      } else {
        result.push({ role: "user", content: [block] });
      }
    }
  }

  return result;
}
