import { describe, expect, it } from "vitest";
import { compactMessages, estimateTokens, shouldCompact, truncateToolOutput } from "../src/core/context.js";
import type { ChatMessage } from "../src/types/index.js";

describe("context management", () => {
  it("truncates oversized tool outputs while preserving head and tail", () => {
    const huge = "A".repeat(10_000) + "MIDDLE" + "Z".repeat(10_000);
    const out = truncateToolOutput(huge, 1000);
    expect(out.length).toBeLessThan(1200);
    expect(out.startsWith("A")).toBe(true);
    expect(out.endsWith("Z")).toBe(true);
    expect(out).toContain("characters omitted");
  });

  it("compacts older messages into a summary while preserving recent turns", () => {
    const messages: ChatMessage[] = Array.from({ length: 12 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i}: ${"detail ".repeat(40)}`,
      timestamp: Date.now() + i,
    }));

    expect(estimateTokens(messages[0].content)).toBeGreaterThan(20);
    expect(shouldCompact(messages, 500, 0.5)).toBe(true);

    const { compacted, summary } = compactMessages(messages, 4);
    expect(compacted.length).toBe(5); // 1 summary + 4 recent
    expect(summary).toContain("Compacted conversation summary");
  });
});
