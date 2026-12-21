import crypto from "node:crypto";
import type { StreamChunk, ToolCall } from "../types/index.js";
import type { CompletionRequest, LLMProvider } from "./base.js";

export interface MockTurn {
  text?: string;
  thinking?: string;
  toolCalls?: ToolCall[];
}

export class MockProvider implements LLMProvider {
  readonly name = "mock";
  private readonly script: MockTurn[];
  private turnIndex = 0;

  constructor(script?: MockTurn[]) {
    this.script = script ? [...script] : [];
  }

  async *stream(req: CompletionRequest): AsyncGenerator<StreamChunk, void, unknown> {
    const scripted = this.script[this.turnIndex];
    this.turnIndex += 1;

    if (scripted) {
      if (scripted.thinking) {
        yield { type: "thinking", thinking: scripted.thinking };
      }
      if (scripted.text) {
        for (const chunk of chunkString(scripted.text, 24)) {
          yield { type: "text", text: chunk };
        }
      }
      for (const tc of scripted.toolCalls ?? []) {
        yield { type: "tool_call", toolCall: tc };
      }
      yield {
        type: "usage",
        usage: { inputTokens: 120, outputTokens: 60, estimatedCostUsd: 0 },
      };
      yield { type: "done", stopReason: scripted.toolCalls?.length ? "tool_use" : "stop" };
      return;
    }

    // Smart interactive fallback when no API key is configured
    const lastMsg = req.messages[req.messages.length - 1];
    if (lastMsg?.role === "tool") {
      const reply = `I inspected the workspace using \`${lastMsg.toolName}\`.\n\n\`\`\`\n${lastMsg.content.slice(0, 800)}\n\`\`\`\n\nConfigure \`ANTHROPIC_API_KEY\`, \`OPENAI_API_KEY\`, \`GEMINI_API_KEY\`, \`OPENROUTER_API_KEY\`, or \`OLLAMA_HOST\` to switch from Mock mode to a live model.`;
      for (const chunk of chunkString(reply, 32)) {
        yield { type: "text", text: chunk };
      }
      yield { type: "usage", usage: { inputTokens: 180, outputTokens: 90, estimatedCostUsd: 0 } };
      yield { type: "done", stopReason: "stop" };
      return;
    }

    const userText = (lastMsg?.content ?? "").toLowerCase();
    if (userText.includes("list") || userText.includes("files") || userText.includes("explore") || userText.includes("repo")) {
      yield { type: "thinking", thinking: "Running glob to inspect workspace files." };
      yield {
        type: "tool_call",
        toolCall: {
          id: `mock_${crypto.randomBytes(4).toString("hex")}`,
          name: "glob",
          arguments: { pattern: "**/*" },
        },
      };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 30, estimatedCostUsd: 0 } };
      yield { type: "done", stopReason: "tool_use" };
      return;
    }

    if (userText.includes("git") || userText.includes("status") || userText.includes("diff")) {
      yield {
        type: "tool_call",
        toolCall: {
          id: `mock_${crypto.randomBytes(4).toString("hex")}`,
          name: "git_status",
          arguments: {},
        },
      };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 30, estimatedCostUsd: 0 } };
      yield { type: "done", stopReason: "tool_use" };
      return;
    }

    const defaultReply =
      "Running in **Mock** mode (no LLM API key detected). Try asking me to `list files` or check `git status` to see live tool execution, or set `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` / `OLLAMA_HOST` for full autonomous coding.";
    for (const chunk of chunkString(defaultReply, 32)) {
      yield { type: "text", text: chunk };
    }
    yield { type: "usage", usage: { inputTokens: 90, outputTokens: 55, estimatedCostUsd: 0 } };
    yield { type: "done", stopReason: "stop" };
  }
}

function chunkString(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}
