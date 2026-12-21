import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MCPClient } from "../src/mcp/client.js";

describe("MCPClient stdio integration", () => {
  let tmpDir: string;
  let serverScript: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-mcp-"));
    serverScript = path.join(tmpDir, "fake-mcp.mjs");
    fs.writeFileSync(
      serverScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "ping", description: "Ping tool", inputSchema: { type: "object", properties: { msg: { type: "string" } } } }] } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "pong:" + (req.params?.arguments?.msg || "") }] } }) + "\\n");
  }
});
`,
      "utf-8"
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("connects to a stdio MCP server, discovers tools, and invokes them", async () => {
    const client = new MCPClient("demo", { command: process.execPath, args: [serverScript] });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe("mcp__demo__ping");

      const res = await tools[0].execute({ msg: "hello" }, {} as never);
      expect(res.isError).toBe(false);
      expect(res.output).toBe("pong:hello");
    } finally {
      client.close();
    }
  });
});
