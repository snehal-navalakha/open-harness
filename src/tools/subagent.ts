import type { ToolDefinition } from "../types/index.js";

export function createSubagentTools(): ToolDefinition[] {
  const spawnSubagent: ToolDefinition = {
    name: "spawn_subagent",
    description: "Delegate a focused sub-task (exploration, code review, isolated implementation) to a child agent with its own context window and return its summary.",
    category: "agent",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Self-contained instructions for the subagent." },
        max_turns: { type: "number", description: "Max tool-call iterations for the subagent (default 12)." },
      },
      required: ["prompt"],
    },
    execute: async (args, ctx) => {
      const prompt = String(args.prompt ?? "").trim();
      if (!prompt) return { output: "prompt is required.", isError: true };
      const maxTurns = Math.max(1, Math.min(25, Number(args.max_turns ?? 12)));
      try {
        const result = await ctx.spawnSubagent(prompt, maxTurns);
        return { output: result };
      } catch (err) {
        return { output: `Subagent failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
  };

  return [spawnSubagent];
}
