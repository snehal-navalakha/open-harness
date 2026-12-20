import { spawn, type ChildProcess } from "node:child_process";
import type { JSONSchema, MCPServerConfig, ToolDefinition } from "../types/index.js";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

interface MCPToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: JSONSchema;
}

export class MCPClient {
  readonly serverName: string;
  private readonly config: MCPServerConfig;
  private proc: ChildProcess | null = null;
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<number, PendingRequest>();

  constructor(serverName: string, config: MCPServerConfig) {
    this.serverName = serverName;
    this.config = config;
  }

  async connect(): Promise<void> {
    this.proc = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout?.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf-8");
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const req = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            if (msg.error) {
              const errObj = msg.error as { message?: string };
              req.reject(new Error(errObj.message || JSON.stringify(msg.error)));
            } else {
              req.resolve(msg.result);
            }
          }
        } catch {
          // ignore non-JSON stdout noise
        }
      }
    });

    this.proc.on("error", (err) => {
      for (const [, req] of this.pending) {
        req.reject(new Error(`MCP server ${this.serverName} spawn error: ${err.message}`));
      }
      this.pending.clear();
    });

    this.proc.on("exit", () => {
      for (const [, req] of this.pending) {
        req.reject(new Error(`MCP server ${this.serverName} exited unexpectedly.`));
      }
      this.pending.clear();
    });

    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "open-harness", version: "0.1.0" },
    });

    this.notify("notifications/initialized", {});
  }

  async listTools(): Promise<ToolDefinition[]> {
    const res = (await this.request("tools/list", {})) as { tools?: MCPToolDescriptor[] };
    const tools = res?.tools ?? [];
    return tools.map((t) => ({
      name: `mcp__${this.serverName}__${t.name}`,
      description: `[MCP:${this.serverName}] ${t.description || t.name}`,
      category: "mcp" as const,
      parameters: t.inputSchema ?? { type: "object", properties: {} },
      execute: async (args) => {
        try {
          const callRes = (await this.request("tools/call", {
            name: t.name,
            arguments: args,
          })) as { content?: Array<{ type: string; text?: string }>; isError?: boolean };

          const text = (callRes?.content ?? [])
            .map((c) => (c.type === "text" ? c.text ?? "" : JSON.stringify(c)))
            .join("\n");

          return {
            output: text || JSON.stringify(callRes),
            isError: Boolean(callRes?.isError),
          };
        } catch (err) {
          return {
            output: `MCP tool error: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
      },
    }));
  }

  close(): void {
    if (this.proc) {
      this.proc.kill("SIGTERM");
      this.proc = null;
    }
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    if (!this.proc?.stdin) {
      return Promise.reject(new Error(`MCP server ${this.serverName} is not connected.`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.proc!.stdin!.write(payload);
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc?.stdin) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
}

export class MCPManager {
  private readonly clients = new Map<string, MCPClient>();

  async connectAll(servers: Record<string, MCPServerConfig>): Promise<{ tools: ToolDefinition[]; errors: string[] }> {
    const tools: ToolDefinition[] = [];
    const errors: string[] = [];

    for (const [name, cfg] of Object.entries(servers)) {
      const client = new MCPClient(name, cfg);
      try {
        await client.connect();
        const serverTools = await client.listTools();
        tools.push(...serverTools);
        this.clients.set(name, client);
      } catch (err) {
        client.close();
        errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { tools, errors };
  }

  listConnected(): string[] {
    return [...this.clients.keys()];
  }

  closeAll(): void {
    for (const client of this.clients.values()) {
      client.close();
    }
    this.clients.clear();
  }
}
