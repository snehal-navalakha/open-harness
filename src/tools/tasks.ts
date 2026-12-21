import type { TaskItem, ToolDefinition } from "../types/index.js";

export function createTaskTools(): ToolDefinition[] {
  const taskWrite: ToolDefinition = {
    name: "task_write",
    description: "Create or update the structured task list for the current session. Use to plan multi-step work and track progress.",
    category: "meta",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "Full updated list of tasks.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "completed", "blocked"] },
              notes: { type: "string" },
            },
            required: ["id", "title", "status"],
          },
        },
      },
      required: ["tasks"],
    },
    execute: async (args, ctx) => {
      const raw = args.tasks as Array<Partial<TaskItem>>;
      if (!Array.isArray(raw)) {
        return { output: "tasks must be an array.", isError: true };
      }
      const VALID_STATUSES = new Set<TaskItem["status"]>(["pending", "in_progress", "completed", "blocked"]);
      const normalized: TaskItem[] = raw.map((t, i) => ({
        id: String(t.id ?? `t${i + 1}`),
        title: String(t.title ?? "Untitled task"),
        status: VALID_STATUSES.has(t.status as TaskItem["status"]) ? (t.status as TaskItem["status"]) : "pending",
        notes: t.notes ? String(t.notes) : undefined,
        updatedAt: Date.now(),
      }));
      ctx.setTasks(normalized);
      ctx.emit({ type: "tasks_updated", tasks: normalized });
      const summary = normalized.map((t) => `[${t.status}] ${t.id}: ${t.title}`).join("\n");
      return { output: `Updated ${normalized.length} tasks:\n${summary}` };
    },
  };

  const taskList: ToolDefinition = {
    name: "task_list",
    description: "Read the current structured task list.",
    category: "read",
    parameters: { type: "object", properties: {} },
    execute: async (_args, ctx) => {
      const tasks = ctx.getTasks();
      if (tasks.length === 0) return { output: "(no tasks)" };
      return { output: tasks.map((t) => `[${t.status}] ${t.id}: ${t.title}`).join("\n") };
    },
  };

  return [taskWrite, taskList];
}
