# Contributing to open-harness

Contributions are welcome!

## Local Setup

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Adding a Provider

1. Implement `LLMProvider` from `src/providers/base.ts`.
2. Register it in `src/providers/registry.ts` and `src/config/config.ts`.
3. Add unit tests covering SSE parsing and tool call streaming.

## Adding a Tool

1. Define a `ToolDefinition` with JSON Schema parameters and appropriate `category` (`read`, `write`, `shell`, `git`, `web`, `mcp`, `agent`, `meta`).
2. Register it in `src/tools/registry.ts`.
3. Call `ctx.recordFileBeforeWrite(path)` before any file mutation so `/rewind` checkpoints stay accurate.
4. Add tests under `tests/`.
