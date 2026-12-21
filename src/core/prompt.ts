import fs from "node:fs";
import path from "node:path";
import { discoverProjectInstructions } from "../config/config.js";
import type { HarnessConfig, TaskItem } from "../types/index.js";

export function buildSystemPrompt(opts: {
  workspace: string;
  config: HarnessConfig;
  tasks: TaskItem[];
  isSubagent?: boolean;
}): string {
  const { workspace, config, tasks, isSubagent } = opts;
  const parts: string[] = [];

  parts.push(
    isSubagent
      ? "You are a focused subagent spawned by open-harness to complete a delegated engineering sub-task. Return a concise, factual summary of findings or changes."
      : "You are open-harness, an autonomous software engineering agent. You inspect codebases, plan multi-step changes, edit files cleanly, run commands/tests, and verify your work."
  );

  parts.push(
    [
      "## Core Engineering Rules",
      "- Read files before editing them. Prefer minimal, surgical `edit_file` or `multi_edit` edits over full rewrites.",
      "- Verify changes by running tests, typechecks, or linters with `bash` whenever applicable.",
      "- Use `task_write` for multi-step work so progress is structured and visible.",
      "- Never fabricate file paths, command output, or test results. Report failures honestly.",
      "- Respect the active permission mode and workspace boundaries.",
    ].join("\n")
  );

  parts.push(
    [
      "## Environment",
      `- Workspace: ${path.resolve(workspace)}`,
      `- Platform: ${process.platform} (${process.arch})`,
      `- Permission mode: ${config.permissionMode}`,
      `- Sandbox mode: ${config.sandboxMode}`,
      `- Provider/Model: ${config.provider}/${config.model}`,
    ].join("\n")
  );

  if (tasks.length > 0) {
    parts.push(
      "## Active Tasks\n" +
        tasks.map((t) => `- [${t.status}] ${t.id}: ${t.title}`).join("\n")
    );
  }

  const instructions = discoverProjectInstructions(workspace);
  if (instructions.length > 0) {
    parts.push("## Project Instructions");
    for (const item of instructions) {
      parts.push(`### ${item.file}\n${item.content}`);
    }
  }

  const memoryFile = path.join(workspace, ".open-harness", "memory.md");
  if (fs.existsSync(memoryFile)) {
    try {
      const mem = fs.readFileSync(memoryFile, "utf-8").trim();
      if (mem) {
        parts.push(`## Project Memory\n${mem.slice(0, 6000)}`);
      }
    } catch {
      // ignore
    }
  }

  if (config.customInstructions) {
    parts.push(`## User Custom Instructions\n${config.customInstructions}`);
  }

  return parts.join("\n\n");
}
