import crypto from "node:crypto";
import type { ChatMessage, StreamChunk } from "../types/index.js";
import { estimateCostUsd, parseSSEStream, type CompletionRequest, type LLMProvider } from "./base.js";

export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(opts: { apiKey?: string; baseUrl?: string } = {}) {
    this.apiKey = opts.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    this.baseUrl = (opts.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  }

  async *stream(req: CompletionRequest): AsyncGenerator<StreamChunk, void, unknown> {
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY or GOOGLE_API_KEY is required for the gemini provider.");
    }

    const contents = convertGeminiMessages(req.messages);
    const payload: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: req.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: req.temperature ?? 0.1,
        maxOutputTokens: req.maxOutputTokens ?? 8192,
      },
    };

    if (req.tools.length > 0) {
      payload.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }

    const url = `${this.baseUrl}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: req.signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`Gemini API error (${res.status}): ${errText}`);
    }

    let inputTokens = 0;
    let outputTokens = 0;

    for await (const evt of parseSSEStream(res.body)) {
      if (!evt.data) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(evt.data) as Record<string, unknown>;
      } catch {
        continue;
      }

      const usage = parsed.usageMetadata as Record<string, number> | undefined;
      if (usage) {
        inputTokens = usage.promptTokenCount ?? inputTokens;
        outputTokens = usage.candidatesTokenCount ?? outputTokens;
      }

      const candidates = parsed.candidates as Array<Record<string, unknown>> | undefined;
      const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
      const parts = content?.parts as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(parts)) continue;

      for (const part of parts) {
        if (typeof part.text === "string" && part.text.length > 0) {
          yield { type: "text", text: part.text };
        }
        if (part.functionCall && typeof part.functionCall === "object") {
          const fc = part.functionCall as Record<string, unknown>;
          yield {
            type: "tool_call",
            toolCall: {
              id: `gemini_${crypto.randomBytes(4).toString("hex")}`,
              name: String(fc.name ?? ""),
              arguments: (fc.args as Record<string, unknown>) ?? {},
            },
          };
        }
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
    yield { type: "done", stopReason: "stop" };
  }
}

function convertGeminiMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      out.push({ role: "user", parts: [{ text: msg.content }] });
    } else if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.toolCalls?.length) {
        for (const tc of msg.toolCalls) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
        }
      }
      if (parts.length > 0) out.push({ role: "model", parts });
    } else if (msg.role === "tool") {
      out.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name: msg.toolName || "tool",
              response: { output: msg.content, isError: Boolean(msg.isError) },
            },
          },
        ],
      });
    }
  }

  return out;
}
