#!/usr/bin/env node
import path from "node:path";
import { runHeadless, runInteractiveRepl } from "../cli/repl.js";
import { loadConfig } from "../config/config.js";
import { CodingAgent } from "../core/agent.js";
import { SessionStore } from "../core/session.js";
import type { HarnessConfig, PermissionMode, SandboxMode } from "../types/index.js";
import { startWebServer } from "../web/server.js";

function parseArgs(argv: string[]) {
  const args = [...argv];
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-p" || a === "--prompt") {
      flags.prompt = args[++i] ?? "";
    } else if (a === "-m" || a === "--model") {
      flags.model = args[++i] ?? "";
    } else if (a === "--provider") {
      flags.provider = args[++i] ?? "";
    } else if (a === "--mode") {
      flags.mode = args[++i] ?? "";
    } else if (a === "--sandbox") {
      flags.sandbox = args[++i] ?? "";
    } else if (a === "-w" || a === "--workspace") {
      flags.workspace = args[++i] ?? "";
    } else if (a === "--session") {
      flags.session = args[++i] ?? "";
    } else if (a === "--port") {
      flags.port = args[++i] ?? "4321";
    } else if (a === "--json") {
      flags.json = true;
    } else if (a === "-h" || a === "--help") {
      flags.help = true;
    } else {
      positional.push(a);
    }
  }

  return { flags, positional };
}

function printUsage() {
  console.log(`open-harness — Open-Source Agentic Coding Harness

Usage:
  open-harness [options]                  Start interactive CLI/TUI session
  open-harness -p "<prompt>" [options]    Run headless single-shot task
  open-harness web [--port 4321]          Launch Devin-style Web Studio UI

Options:
  -w, --workspace <dir>   Target workspace directory (default: cwd)
  --provider <name>       anthropic | openai | gemini | openrouter | ollama | mock | auto
  -m, --model <name>      Model name (e.g. claude-sonnet-4-20250514, gpt-4.1, gemini-2.5-pro)
  --mode <mode>           Permission mode: ask | auto-edit | plan | yolo
  --sandbox <mode>        Execution sandbox: local | docker
  --session <id>          Resume an existing session ID
  -p, --prompt <text>     Run in headless mode with a prompt
  --json                  Emit structured JSON in headless mode
  --port <num>            Port for Web Studio server (default: 4321)
  -h, --help              Show this help
`);
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printUsage();
    return;
  }

  const workspace = path.resolve(String(flags.workspace || process.cwd()));
  const overrides: Partial<HarnessConfig> = {};
  if (flags.provider) overrides.provider = String(flags.provider) as HarnessConfig["provider"];
  if (flags.model) overrides.model = String(flags.model);
  if (flags.mode) overrides.permissionMode = String(flags.mode) as PermissionMode;
  if (flags.sandbox) overrides.sandboxMode = String(flags.sandbox) as SandboxMode;

  const config = loadConfig(workspace, overrides);

  if (positional[0] === "web") {
    const port = Number(flags.port || process.env.PORT || 4321);
    const server = await startWebServer({ workspace, config, port });
    console.log(`open-harness Web Studio running at http://localhost:${server.port}`);
    console.log(`Workspace: ${workspace} | Provider: ${config.provider}/${config.model}`);
    return;
  }

  const store = new SessionStore();
  const existingSession = flags.session ? store.load(String(flags.session)) ?? undefined : undefined;
  const agent = new CodingAgent({ workspace, config, sessionStore: store, session: existingSession });
  const cleanup = () => {
    agent.dispose();
    process.exit(130);
  };
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
  await agent.initMCP();

  if (flags.prompt) {
    try {
      await runHeadless(agent, String(flags.prompt), { json: Boolean(flags.json) });
    } finally {
      agent.dispose();
    }
    return;
  }

  await runInteractiveRepl(agent);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
