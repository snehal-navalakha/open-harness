import type { ToolDefinition } from "../types/index.js";

export function createShellTools(): ToolDefinition[] {
  const bashTool: ToolDefinition = {
    name: "bash",
    description: "Execute a shell command in the workspace (or Docker sandbox when enabled). Supports optional timeout_ms and background execution.",
    category: "shell",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        cwd: { type: "string", description: "Optional working directory relative to workspace." },
        timeout_ms: { type: "number", description: "Timeout in milliseconds (default 60000)." },
        background: { type: "boolean", description: "Run as a background process and return its background_id." },
      },
      required: ["command"],
    },
    execute: async (args, ctx) => {
      const command = String(args.command ?? "").trim();
      if (!command) return { output: "command is required.", isError: true };
      const res = await ctx.executeShell(command, {
        cwd: args.cwd ? String(args.cwd) : undefined,
        timeoutMs: args.timeout_ms ? Number(args.timeout_ms) : undefined,
        background: Boolean(args.background),
      });

      const combined = [
        res.stdout ? res.stdout.trimEnd() : "",
        res.stderr ? `[stderr]\n${res.stderr.trimEnd()}` : "",
        `[exit_code=${res.exitCode}]`,
      ]
        .filter(Boolean)
        .join("\n");

      return {
        output: combined,
        isError: res.exitCode !== 0,
        metadata: { exitCode: res.exitCode, backgroundId: res.backgroundId },
      };
    },
  };

  const bgOutputTool: ToolDefinition = {
    name: "background_output",
    description: "Read output and status of a background shell process started with bash(background=true).",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        background_id: { type: "string", description: "Background process ID." },
      },
      required: ["background_id"],
    },
    execute: async (args, ctx) => {
      const status = ctx.getBackgroundOutput(String(args.background_id));
      return {
        output: `[running=${status.running}, exit_code=${status.exitCode}]\n${status.output}`,
      };
    },
  };

  const bgKillTool: ToolDefinition = {
    name: "background_kill",
    description: "Terminate a background shell process by ID.",
    category: "shell",
    parameters: {
      type: "object",
      properties: {
        background_id: { type: "string", description: "Background process ID." },
      },
      required: ["background_id"],
    },
    execute: async (args, ctx) => {
      const killed = ctx.killBackground(String(args.background_id));
      return {
        output: killed ? `Killed background process ${args.background_id}.` : `No active process ${args.background_id}.`,
        isError: !killed,
      };
    },
  };

  return [bashTool, bgOutputTool, bgKillTool];
}
