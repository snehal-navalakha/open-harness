import crypto from "node:crypto";
import type { ChatMessage } from "../types/index.js";

const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateTokens(m.content || "");
    if (m.toolCalls?.length) {
      total += estimateTokens(JSON.stringify(m.toolCalls));
    }
    total += 8;
  }
  return total;
}

export function truncateToolOutput(output: string, maxChars = 24_000): string {
  if (output.length <= maxChars) return output;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.floor(maxChars * 0.30);
  const omitted = output.length - head - tail;
  return `${output.slice(0, head)}\n\n... [${omitted} characters omitted for context budget] ...\n\n${output.slice(-tail)}`;
}

export function shouldCompact(
  messages: ChatMessage[],
  maxContextTokens: number,
  threshold = 0.78
): boolean {
  if (messages.length < 8) return false;
  return estimateMessagesTokens(messages) >= maxContextTokens * threshold;
}

export function compactMessages(
  messages: ChatMessage[],
  keepRecent = 6
): { compacted: ChatMessage[]; summary: string } {
  if (messages.length <= keepRecent) {
    return { compacted: [...messages], summary: "Nothing to compact." };
  }

  const older = messages.slice(0, messages.length - keepRecent);
  const recent = messages.slice(messages.length - keepRecent);

  // Ensure recent does not start with an orphaned tool result
  while (recent.length > 0 && recent[0].role === "tool") {
    older.push(recent.shift()!);
  }

  const summaryLines: string[] = [];
  const toolsUsed = new Set<string>();
  const filesTouched = new Set<string>();

  for (const msg of older) {
    if (msg.role === "user") {
      summaryLines.push(`- User: ${msg.content.replace(/\s+/g, " ").slice(0, 180)}`);
    } else if (msg.role === "assistant") {
      if (msg.content) {
        summaryLines.push(`- Assistant: ${msg.content.replace(/\s+/g, " ").slice(0, 180)}`);
      }
      for (const tc of msg.toolCalls ?? []) {
        toolsUsed.add(tc.name);
        if (typeof tc.arguments.path === "string") {
          filesTouched.add(tc.arguments.path);
        }
      }
    }
  }

  const summaryParts = [
    `[Compacted conversation summary of ${older.length} earlier messages]`,
    toolsUsed.size ? `Tools used: ${[...toolsUsed].join(", ")}` : "",
    filesTouched.size ? `Files referenced: ${[...filesTouched].join(", ")}` : "",
    "Key turns:",
    ...summaryLines.slice(-14),
  ].filter(Boolean);

  const summaryText = summaryParts.join("\n");
  const summaryMessage: ChatMessage = {
    id: `msg_${crypto.randomBytes(4).toString("hex")}`,
    role: "user",
    content: summaryText,
    timestamp: Date.now(),
  };

  return {
    compacted: [summaryMessage, ...recent],
    summary: summaryText,
  };
}
