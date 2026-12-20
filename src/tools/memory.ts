import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../types/index.js";

function memoryPath(workspace: string): string {
  return path.join(workspace, ".open-harness", "memory.md");
}

export function createMemoryTools(): ToolDefinition[] {
  const memoryRead: ToolDefinition = {
    name: "memory_read",
    description: "Read persistent project memory stored in .open-harness/memory.md.",
    category: "read",
    parameters: { type: "object", properties: {} },
    execute: async (_args, ctx) => {
      const file = memoryPath(ctx.workspace);
      if (!fs.existsSync(file)) return { output: "(no project memory recorded yet)" };
      return { output: fs.readFileSync(file, "utf-8") };
    },
  };

  const memoryWrite: ToolDefinition = {
    name: "memory_write",
    description: "Append or replace durable project notes (architecture gotchas, test commands, conventions) in .open-harness/memory.md.",
    category: "write",
    parameters: {
      type: "object",
      properties: {
        note: { type: "string", description: "Concise Markdown note to save." },
        replace: { type: "boolean", description: "If true, overwrites memory.md instead of appending." },
      },
      required: ["note"],
    },
    execute: async (args, ctx) => {
      const file = memoryPath(ctx.workspace);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const note = String(args.note ?? "").trim();
      if (!note) return { output: "note is required.", isError: true };
      if (args.replace) {
        fs.writeFileSync(file, `${note}\n`, "utf-8");
      } else {
        const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "# Project Memory\n\n";
        const stamped = `- ${note} _(${new Date().toISOString().slice(0, 10)})_\n`;
        fs.writeFileSync(file, `${existing.trimEnd()}\n${stamped}`, "utf-8");
      }
      return { output: `Saved note to .open-harness/memory.md.` };
    },
  };

  return [memoryRead, memoryWrite];
}
