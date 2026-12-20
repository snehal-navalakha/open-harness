import type { ChatMessage, StreamChunk } from "../types/index.js";
import { estimateCostUsd, parseSSEStream, safeJsonParse, type CompletionRequest, type LLMProvider } from "./base.js";

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly extraHeaders: Record<string, string>;

  constructor(opts: {
    name?: string;
    apiKey?: string;
    baseUrl?: string;
    extraHeaders?: Record<string, string>;
  } = {}) {
    this.name = opts.name || "openai";
    this.apiKey = opts.apiKey ?? (this.name === "openai" ? process.env.OPENAI_API_KEY || "" : "");
    this.baseUrl = (opts.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
    this.extraHeaders = opts.extraHeaders || {};
  }

  async *stream(req: CompletionRequest): AsyncGenerator<StreamChunk, void, unknown> {
    if (!this.apiKey && this.name !== "ollama") {
      throw new Error(`API key is required for the ${this.name} provider.`);
    }

    const messages = convertOpenAIMessages(req.systemPrompt, req.messages);
    const tools = req.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    const payload: Record<string, unknown> = {
      model: req.model,
      messages,
      temperature: req.temperature ?? 0.1,
      max_tokens: req.maxOutputTokens ?? 8192,
      stream: true,
      stream_options: { include_usage: true },
    };

    if (tools.length > 0) {
      payload.tools = tools;
      payload.tool_choice = "auto";
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...this.extraHeaders,
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`${this.name} API error (${res.status}): ${errText}`);
    }

    const pendingTools = new Map<number, { id: string; name: string; args: string }>();
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason = "stop";

    for await (const evt of parseSSEStream(res.body)) {
      if (!evt.data || evt.data === "[DONE]") continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(evt.data) as Record<string, unknown>;
      } catch {
        continue;
      }

      const usage = parsed.usage as Record<string, number> | undefined;
      if (usage) {
        inputTokens = usage.prompt_tokens ?? inputTokens;
        outputTokens = usage.completion_tokens ?? outputTokens;
      }

      const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
      const choice = choices?.[0];
      if (!choice) continue;

      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        stopReason = choice.finish_reason;
      }

      const delta = choice.delta as Record<string, unknown> | undefined;
      if (!delta) continue;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield { type: "text", text: delta.content };
      }

      if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
        yield { type: "thinking", thinking: delta.reasoning_content };
      }

      const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          const existing = pendingTools.get(idx) ?? {
            id: String(tc.id || `call_${idx}`),
            name: "",
            args: "",
          };
          if (typeof tc.id === "string" && tc.id) existing.id = tc.id;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (typeof fn?.name === "string" && fn.name) existing.name += fn.name;
          if (typeof fn?.arguments === "string") existing.args += fn.arguments;
          pendingTools.set(idx, existing);
        }
      }
    }

    for (const [, tool] of [...pendingTools.entries()].sort((a, b) => a[0] - b[0])) {
      if (tool.name) {
        yield {
          type: "tool_call",
          toolCall: {
            id: tool.id,
            name: tool.name,
            arguments: safeJsonParse(tool.args),
          },
        };
      }
    }

    yield {
      type: "usage",
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateCostUsd(req.model, inputTokens, outputTokens),
      },
    };
    yield { type: "done", stopReason };
  }
}

function convertOpenAIMessages(systemPrompt: string, messages: ChatMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [{ role: "system", content: systemPrompt }];

  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      out.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: msg.content || null,
      };
      if (msg.toolCalls?.length) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        }));
      }
      out.push(entry);
    } else if (msg.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "unknown",
        content: msg.content,
      });
    }
  }

  return out;
}
