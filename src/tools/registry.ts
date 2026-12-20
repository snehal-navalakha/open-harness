import type { ToolDefinition } from "../types/index.js";
import { createFileTools } from "./files.js";
import { createGitTools } from "./git.js";
import { createMemoryTools } from "./memory.js";
import { createSearchTools } from "./search.js";
import { createShellTools } from "./shell.js";
import { createSubagentTools } from "./subagent.js";
import { createTaskTools } from "./tasks.js";
import { createWebTools } from "./web.js";

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  constructor(initialTools: ToolDefinition[] = []) {
    for (const tool of initialTools) {
      this.register(tool);
    }
  }

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  registerMany(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }
}

export function createDefaultToolRegistry(opts: { includeSubagent?: boolean } = {}): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerMany(createFileTools());
  registry.registerMany(createSearchTools());
  registry.registerMany(createShellTools());
  registry.registerMany(createGitTools());
  registry.registerMany(createTaskTools());
  registry.registerMany(createMemoryTools());
  registry.registerMany(createWebTools());
  if (opts.includeSubagent !== false) {
    registry.registerMany(createSubagentTools());
  }
  return registry;
}
