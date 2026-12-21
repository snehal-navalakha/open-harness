import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { CodingAgent } from "../core/agent.js";
import type { AgentEvent, ApprovalRequest } from "../types/index.js";
import { handleSlashCommand } from "./commands.js";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
};

export async function runHeadless(agent: CodingAgent, prompt: string, opts: { json?: boolean } = {}): Promise<void> {
  const events: AgentEvent[] = [];
  agent.on((evt) => {
    events.push(evt);
    if (!opts.json) {
      if (evt.type === "text_delta") {
        process.stdout.write(evt.text);
      } else if (evt.type === "tool_start") {
        process.stderr.write(`${C.dim}[tool] ${evt.toolCall.name}(${JSON.stringify(evt.toolCall.arguments).slice(0, 100)})${C.reset}\n`);
      } else if (evt.type === "error") {
        process.stderr.write(`${C.red}[error] ${evt.message}${C.reset}\n`);
      }
    }
  });

  const response = await agent.run(prompt);
  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          sessionId: agent.session.metadata.id,
          provider: agent.config.provider,
          model: agent.config.model,
          response,
          usage: agent.session.metadata.usage,
          tasks: agent.session.tasks,
          eventsCount: events.length,
        },
        null,
        2
      ) + "\n"
    );
  } else if (response && !response.endsWith("\n")) {
    process.stdout.write("\n");
  }
}

export async function runInteractiveRepl(agent: CodingAgent): Promise<void> {
  const rl = readline.createInterface({ input, output });

  agent.permissions.setApprovalHandler(async (req: ApprovalRequest) => {
    const answer = await rl.question(
      `\n${C.yellow}[approval required]${C.reset} ${req.summary}\nAllow? (y/N): `
    );
    return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
  });

  let printedHeader = false;
  agent.on((evt) => {
    switch (evt.type) {
      case "thinking_delta":
        process.stdout.write(`${C.dim}${evt.text}${C.reset}`);
        break;
      case "text_delta":
        if (!printedHeader) {
          process.stdout.write(`\n${C.cyan}${C.bold}assistant>${C.reset} `);
          printedHeader = true;
        }
        process.stdout.write(evt.text);
        break;
      case "tool_start":
        printedHeader = false;
        process.stdout.write(
          `\n${C.magenta}▸ ${evt.toolCall.name}${C.reset} ${C.dim}${JSON.stringify(evt.toolCall.arguments).slice(0, 120)}${C.reset}\n`
        );
        break;
      case "tool_end": {
        const icon = evt.result.isError ? `${C.red}✗` : `${C.green}✓`;
        const preview = evt.result.output.split(/\r?\n/)[0]?.slice(0, 120) ?? "";
        process.stdout.write(`  ${icon} ${C.dim}(${evt.durationMs}ms) ${preview}${C.reset}\n`);
        break;
      }
      case "compaction":
        process.stdout.write(`${C.yellow}[compacted ${evt.beforeMessages} -> ${evt.afterMessages} msgs]${C.reset}\n`);
        break;
      case "checkpoint_created":
        process.stdout.write(`${C.dim}[checkpoint ${evt.checkpoint.id} saved]${C.reset}\n`);
        break;
      case "error":
        process.stdout.write(`\n${C.red}[error] ${evt.message}${C.reset}\n`);
        break;
      case "turn_end":
        printedHeader = false;
        process.stdout.write("\n");
        break;
      default:
        break;
    }
  });

  console.log(`${C.bold}${C.cyan}open-harness v0.1.0${C.reset} — Open-Source Coding Harness`);
  console.log(
    `${C.dim}Workspace: ${agent.workspace} | Model: ${agent.config.provider}/${agent.config.model} | Mode: ${agent.config.permissionMode} | Sandbox: ${agent.config.sandboxMode}${C.reset}`
  );
  console.log(`${C.dim}Type /help for commands, or enter a coding task.${C.reset}\n`);

  try {
    while (true) {
      const line = await rl.question(`${C.green}${C.bold}you>${C.reset} `);
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("/")) {
        const cmdRes = await handleSlashCommand(trimmed, agent);
        if (cmdRes.output) console.log(cmdRes.output);
        if (cmdRes.exit) break;
        continue;
      }

      try {
        await agent.run(trimmed);
      } catch {
        // already displayed by error event
      }
    }
  } finally {
    rl.close();
    agent.dispose();
  }
}
