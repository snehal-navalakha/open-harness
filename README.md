# open-harness

An open-source, zero-runtime-dependency agentic coding harness built in TypeScript that combines:

- **Claude Code's CLI/TUI speed**: interactive terminal REPL, surgical `edit_file` / `multi_edit`, `glob`/`grep`/`repo_map`, slash commands, `AGENTS.md`/`CLAUDE.md` discovery, checkpoints & `/rewind`, subagents, and MCP stdio integration.
- **Codex's sandboxing & CI ergonomics**: optional Docker sandbox execution (`--sandbox docker`), command allow/deny policies, secret redaction, and headless JSON mode (`-p "..." --json`).
- **Devin's Web Studio**: a built-in multi-session Web UI (`open-harness web`) with streaming tool cards, live file explorer, git diff viewer, structured task board, and workspace terminal.

---

## Quick Start

```bash
npm install
npm run build
```

Set any supported model API key (or run with no key in `mock` mode to test the harness locally):

```bash
export ANTHROPIC_API_KEY="sk-ant-..."   # Claude Sonnet / Opus
# or
export OPENAI_API_KEY="sk-..."          # GPT-4.1 / o3 / o4-mini / Codex
# or
export GEMINI_API_KEY="..."             # Gemini 2.5 Pro / Flash
# or
export OPENROUTER_API_KEY="..."         # Any OpenRouter model
# or
export OLLAMA_HOST="http://localhost:11434"
```

### Interactive CLI / TUI

```bash
node dist/bin/open-harness.js
```

### Headless / CI Mode

```bash
node dist/bin/open-harness.js -p "Run tests and fix any failures" --mode auto-edit --json
```

### Devin-Style Web Studio

```bash
node dist/bin/open-harness.js web --port 4321
```

Open `http://localhost:4321` for multi-session chat, live streaming tool execution, file explorer, git diff viewer, task board, checkpoint rewind, and workspace terminal.

---

## Architecture

```
src/
├── providers/   # Anthropic, OpenAI/OpenRouter/Ollama, Gemini, Mock (SSE streaming + cost tracking)
├── tools/       # files, search/repo_map, shell/background, git, tasks, memory, web_fetch, subagent
├── sandbox/     # Local & Docker sandbox executor + file-level CheckpointManager (/rewind)
├── mcp/         # JSON-RPC 2.0 stdio MCP client (auto-discovers & registers external MCP tools)
├── core/        # CodingAgent loop, PermissionGuard + secret redaction, auto-compaction, JSONL sessions
├── cli/         # Interactive REPL, slash commands (/mode, /model, /diff, /rewind, /compact, /cost)
└── web/         # HTTP + SSE Web Studio server and single-page dark-mode frontend
```

---

## Configuration

`open-harness` merges configuration from:

1. Built-in defaults
2. `~/.open-harness/config.json`
3. `<workspace>/.open-harness.json`
4. Environment variables (`OPEN_HARNESS_PROVIDER`, `OPEN_HARNESS_MODEL`, `OPEN_HARNESS_BASE_URL`)
5. CLI flags

Example `.open-harness.json`:

```json
{
  "provider": "anthropic",
  "model": "claude-sonnet-4-20250514",
  "permissionMode": "auto-edit",
  "sandboxMode": "local",
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    }
  }
}
```

Project instructions are automatically loaded from `AGENTS.md`, `CLAUDE.md`, `HARNESS.md`, `.open-harness/rules.md`, and `.open-harness/memory.md`.

---

## Docker Sandbox

Build the isolated sandbox image once:

```bash
docker build -f docker/Dockerfile.sandbox -t open-harness-sandbox:latest .
node dist/bin/open-harness.js --sandbox docker --mode yolo
```

Commands run with `--network none`, 2GB memory limit, and 2 CPU limit with only the target workspace mounted at `/workspace`.

---

## Permission Modes

| Mode | Read / Search | File Edits | Shell / Git |
| :--- | :--- | :--- | :--- |
| `plan` | Allowed | Blocked | Blocked |
| `ask` | Allowed | Prompt user | Prompt user |
| `auto-edit` | Allowed | Auto-approved | Prompt user (or allowCommands) |
| `yolo` | Allowed | Auto-approved | Auto-approved (still enforces `denyCommands`) |

---

## Development & Tests

```bash
npm run typecheck
npm run build
npm test
```

## License

MIT — see [LICENSE](./LICENSE).
