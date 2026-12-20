import type { ToolDefinition } from "../types/index.js";

export function createGitTools(): ToolDefinition[] {
  const gitStatus: ToolDefinition = {
    name: "git_status",
    description: "Show current git branch and working tree status.",
    category: "read",
    parameters: { type: "object", properties: {} },
    execute: async (_args, ctx) => {
      const res = await ctx.executeShell("git status -sb");
      return { output: (res.stdout || res.stderr).trim(), isError: res.exitCode !== 0 };
    },
  };

  const gitDiff: ToolDefinition = {
    name: "git_diff",
    description: "Show git diff for unstaged or staged changes, optionally scoped to a path.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        staged: { type: "boolean", description: "Inspect staged changes (--cached)." },
        path: { type: "string", description: "Optional file path." },
      },
    },
    execute: async (args, ctx) => {
      const staged = args.staged ? "--cached " : "";
      const target = args.path ? `-- ${JSON.stringify(String(args.path))}` : "";
      const res = await ctx.executeShell(`git diff ${staged}${target}`.trim());
      return { output: (res.stdout || "(no diff)").trim(), isError: res.exitCode !== 0 };
    },
  };

  const gitLog: ToolDefinition = {
    name: "git_log",
    description: "Show recent git commits.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Number of commits (default 10)." },
      },
    },
    execute: async (args, ctx) => {
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 10)));
      const res = await ctx.executeShell(`git log -n ${limit} --oneline --decorate`);
      return { output: (res.stdout || res.stderr).trim(), isError: res.exitCode !== 0 };
    },
  };

  const gitCommit: ToolDefinition = {
    name: "git_commit",
    description: "Stage specified files (or all modified files) and create a git commit.",
    category: "git",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "Commit message." },
        files: {
          type: "array",
          description: "Optional list of file paths to stage. If omitted, stages all tracked/untracked changes.",
          items: { type: "string" },
        },
      },
      required: ["message"],
    },
    execute: async (args, ctx) => {
      const files = Array.isArray(args.files) && args.files.length > 0
        ? args.files.map((f) => JSON.stringify(String(f))).join(" ")
        : "-A";
      const addRes = await ctx.executeShell(`git add ${files}`);
      if (addRes.exitCode !== 0) {
        return { output: addRes.stderr || addRes.stdout, isError: true };
      }
      const msg = JSON.stringify(String(args.message));
      const commitRes = await ctx.executeShell(`git commit -m ${msg}`);
      return {
        output: (commitRes.stdout || commitRes.stderr).trim(),
        isError: commitRes.exitCode !== 0,
      };
    },
  };

  return [gitStatus, gitDiff, gitLog, gitCommit];
}
