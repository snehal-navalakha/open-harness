import type { CodingAgent } from "../core/agent.js";
import type { HarnessConfig, PermissionMode } from "../types/index.js";

export interface CommandResult {
  handled: boolean;
  output?: string;
  exit?: boolean;
}

export async function handleSlashCommand(line: string, agent: CodingAgent): Promise<CommandResult> {
  const trimmed = line.trim();
  if (!trimmed.startsWith("/")) return { handled: false };

  const [cmd, ...rest] = trimmed.split(/\s+/);
  const arg = rest.join(" ").trim();

  switch (cmd.toLowerCase()) {
    case "/exit":
    case "/quit":
      return { handled: true, output: "Goodbye.", exit: true };

    case "/help":
      return {
        handled: true,
        output: [
          "Available slash commands:",
          "  /help                  Show this help",
          "  /mode <mode>           Switch permission mode: ask | auto-edit | plan | yolo",
          "  /model <model> [prov]  Switch model (and optionally provider)",
          "  /diff                  Show current git diff",
          "  /tasks                 Show current session tasks",
          "  /checkpoints           List file checkpoints",
          "  /rewind [id]           Rewind workspace edits to the last (or specified) checkpoint",
          "  /compact               Compact conversation history to save context tokens",
          "  /sessions              List recent saved sessions",
          "  /mcp                   List connected MCP servers",
          "  /cost                  Show token usage and estimated cost",
          "  /clear                 Clear conversation messages in current session",
          "  /exit                  Exit open-harness",
        ].join("\n"),
      };

    case "/mode": {
      const valid: PermissionMode[] = ["ask", "auto-edit", "plan", "yolo"];
      if (!arg) {
        return { handled: true, output: `Current permission mode: ${agent.permissions.getMode()}` };
      }
      if (!valid.includes(arg as PermissionMode)) {
        return { handled: true, output: `Invalid mode "${arg}". Choose one of: ${valid.join(", ")}` };
      }
      agent.setPermissionMode(arg as PermissionMode);
      return { handled: true, output: `Permission mode set to: ${arg}` };
    }

    case "/model": {
      if (!arg) {
        return { handled: true, output: `Current model: ${agent.config.provider}/${agent.config.model}` };
      }
      const [model, provider] = arg.split(/\s+/);
      agent.setModel(model, provider as HarnessConfig["provider"] | undefined);
      return { handled: true, output: `Switched to: ${agent.config.provider}/${agent.config.model}` };
    }

    case "/diff": {
      const res = await agent.shell.execute("git diff");
      return { handled: true, output: res.stdout.trim() || "(no unstaged git diff)" };
    }

    case "/tasks": {
      if (agent.session.tasks.length === 0) {
        return { handled: true, output: "(no tasks)" };
      }
      return {
        handled: true,
        output: agent.session.tasks.map((t) => `[${t.status}] ${t.id}: ${t.title}`).join("\n"),
      };
    }

    case "/checkpoints": {
      const list = agent.checkpoints.list();
      if (list.length === 0) return { handled: true, output: "(no checkpoints yet)" };
      return {
        handled: true,
        output: list
          .map((c) => `${c.id}  ${new Date(c.timestamp).toLocaleTimeString()}  (${Object.keys(c.files).length} files)  ${c.label}`)
          .join("\n"),
      };
    }

    case "/rewind": {
      try {
        const res = agent.rewind(arg || undefined);
        return {
          handled: true,
          output: `Rewound ${res.checkpointId}. Restored: ${res.restored.join(", ") || "none"}; Deleted: ${res.deleted.join(", ") || "none"}.`,
        };
      } catch (err) {
        return { handled: true, output: err instanceof Error ? err.message : String(err) };
      }
    }

    case "/compact": {
      const res = agent.compactNow();
      return { handled: true, output: `Compacted conversation: ${res.before} -> ${res.after} messages.` };
    }

    case "/sessions": {
      const sessions = agent.sessionStore.list().slice(0, 15);
      if (sessions.length === 0) return { handled: true, output: "(no saved sessions)" };
      return {
        handled: true,
        output: sessions
          .map((s) => `${s.id}  [${s.provider}/${s.model}]  (${s.messageCount} msgs)  ${s.title}`)
          .join("\n"),
      };
    }

    case "/mcp": {
      const connected = agent.mcp.listConnected();
      return {
        handled: true,
        output: connected.length ? `Connected MCP servers: ${connected.join(", ")}` : "(no MCP servers connected)",
      };
    }

    case "/cost": {
      const u = agent.session.metadata.usage;
      return {
        handled: true,
        output: `Tokens: in=${u.inputTokens.toLocaleString()} out=${u.outputTokens.toLocaleString()} | Estimated cost: $${u.estimatedCostUsd.toFixed(4)}`,
      };
    }

    case "/clear": {
      agent.session.messages = [];
      return { handled: true, output: "Cleared conversation history." };
    }

    default:
      return { handled: true, output: `Unknown command: ${cmd}. Type /help for available commands.` };
  }
}
