import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleSlashCommand } from "../cli/commands.js";
import { CodingAgent } from "../core/agent.js";
import { SessionStore } from "../core/session.js";
import type { LLMProvider } from "../providers/base.js";
import type { HarnessConfig, PermissionMode } from "../types/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IGNORED = new Set([".git", "node_modules", "dist", ".open-harness", "__pycache__"]);

export interface WebServerHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

export async function startWebServer(opts: {
  workspace: string;
  config: HarnessConfig;
  port?: number;
  sessionStore?: SessionStore;
  provider?: LLMProvider;
}): Promise<WebServerHandle> {
  const workspace = path.resolve(opts.workspace);
  const store = opts.sessionStore ?? new SessionStore();
  const agents = new Map<string, CodingAgent>();

  function getOrCreateAgent(sessionId?: string): CodingAgent {
    if (sessionId && agents.has(sessionId)) {
      return agents.get(sessionId)!;
    }
    const existing = sessionId ? store.load(sessionId) ?? undefined : undefined;
    const agent = new CodingAgent({
      workspace,
      config: opts.config,
      provider: opts.provider,
      sessionStore: store,
      session: existing,
    });
    agents.set(agent.session.metadata.id, agent);
    return agent;
  }

  // Ensure at least one session exists
  const existingList = store.list();
  if (existingList.length === 0) {
    getOrCreateAgent();
  }

  const publicHtmlPath = path.join(__dirname, "public", "index.html");

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.existsSync(publicHtmlPath)
          ? fs.readFileSync(publicHtmlPath, "utf-8")
          : "<h1>open-harness Web Studio</h1>";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, {
          ok: true,
          workspace,
          provider: opts.config.provider,
          model: opts.config.model,
          sandboxMode: opts.config.sandboxMode,
        });
      }

      if (req.method === "GET" && pathname === "/api/sessions") {
        return sendJson(res, 200, { sessions: store.list() });
      }

      if (req.method === "POST" && pathname === "/api/sessions") {
        const body = await readBody(req);
        const agent = new CodingAgent({
          workspace,
          config: {
            ...opts.config,
            permissionMode: (body.permissionMode as PermissionMode) || opts.config.permissionMode,
            model: (body.model as string) || opts.config.model,
          },
          provider: opts.provider,
          sessionStore: store,
        });
        if (typeof body.title === "string" && body.title.trim()) {
          agent.session.metadata.title = body.title.trim();
          store.save(agent.session);
        }
        agents.set(agent.session.metadata.id, agent);
        return sendJson(res, 201, { session: agent.session });
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionMatch) {
        const id = decodeURIComponent(sessionMatch[1]);
        if (req.method === "GET") {
          const loaded = agents.get(id)?.session ?? store.load(id);
          if (!loaded) return sendJson(res, 404, { error: "Session not found" });
          return sendJson(res, 200, { session: loaded });
        }
        if (req.method === "DELETE") {
          agents.get(id)?.dispose();
          agents.delete(id);
          store.delete(id);
          return sendJson(res, 200, { deleted: true });
        }
      }

      const settingsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/settings$/);
      if (settingsMatch && req.method === "POST") {
        const id = decodeURIComponent(settingsMatch[1]);
        const body = await readBody(req);
        const agent = getOrCreateAgent(id);
        if (typeof body.permissionMode === "string") {
          agent.setPermissionMode(body.permissionMode as PermissionMode);
        }
        if (typeof body.model === "string" && body.model.trim()) {
          agent.setModel(
            body.model.trim(),
            typeof body.provider === "string" ? (body.provider as HarnessConfig["provider"]) : undefined
          );
        }
        return sendJson(res, 200, { metadata: agent.session.metadata });
      }

      const rewindMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/rewind$/);
      if (rewindMatch && req.method === "POST") {
        const id = decodeURIComponent(rewindMatch[1]);
        const body = await readBody(req);
        const agent = getOrCreateAgent(id);
        const result = agent.rewind(typeof body.checkpointId === "string" ? body.checkpointId : undefined);
        return sendJson(res, 200, { result, checkpoints: agent.checkpoints.list() });
      }

      const chatMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/chat$/);
      if (chatMatch && req.method === "POST") {
        const id = decodeURIComponent(chatMatch[1]);
        const body = await readBody(req);
        const message = String(body.message ?? "").trim();
        if (!message) return sendJson(res, 400, { error: "message is required" });

        const agent = getOrCreateAgent(id);

        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });

        const sendEvent = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        if (message.startsWith("/")) {
          const cmdRes = await handleSlashCommand(message, agent);
          sendEvent("text_delta", { type: "text_delta", text: cmdRes.output ?? "" });
          sendEvent("done", { session: agent.session });
          res.end();
          return;
        }

        const unsub = agent.on((evt) => {
          sendEvent(evt.type, evt);
        });

        try {
          await agent.run(message);
          sendEvent("done", { session: agent.session });
        } catch (err) {
          sendEvent("error", { message: err instanceof Error ? err.message : String(err) });
        } finally {
          unsub();
          res.end();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/files") {
        const files = listWorkspaceFiles(workspace);
        return sendJson(res, 200, { workspace, files });
      }

      if (req.method === "GET" && pathname === "/api/file") {
        const rel = url.searchParams.get("path") || "";
        const abs = path.resolve(workspace, rel);
        if (path.relative(workspace, abs).startsWith("..")) {
          return sendJson(res, 403, { error: "Access denied" });
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return sendJson(res, 404, { error: "File not found" });
        }
        const content = fs.readFileSync(abs, "utf-8");
        return sendJson(res, 200, { path: rel, content: content.slice(0, 200_000) });
      }

      if (req.method === "GET" && pathname === "/api/diff") {
        const agent = getOrCreateAgent(store.list()[0]?.id);
        const [statusRes, diffRes] = await Promise.all([
          agent.shell.execute("git status -sb"),
          agent.shell.execute("git diff"),
        ]);
        return sendJson(res, 200, {
          status: statusRes.stdout || statusRes.stderr,
          diff: diffRes.stdout || "",
        });
      }

      if (req.method === "POST" && pathname === "/api/terminal") {
        const body = await readBody(req);
        const command = String(body.command ?? "").trim();
        if (!command) return sendJson(res, 400, { error: "command is required" });
        const agent = getOrCreateAgent(store.list()[0]?.id);
        const decision = await agent.permissions.check("bash", "shell", { command });
        if (!decision.allowed) {
          return sendJson(res, 403, { error: decision.reason || "Command blocked by policy" });
        }
        const execRes = await agent.shell.execute(command, { timeoutMs: 30_000 });
        return sendJson(res, 200, execRes);
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(opts.port ?? 4321, "0.0.0.0", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : opts.port ?? 4321;

  return {
    server,
    port: actualPort,
    close: async () => {
      for (const a of agents.values()) a.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf-8");
    });
    req.on("end", () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function listWorkspaceFiles(root: string, dir = root, out: string[] = [], limit = 400): string[] {
  if (out.length >= limit) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.isDirectory()) {
      if (IGNORED.has(entry.name)) continue;
      listWorkspaceFiles(root, path.join(dir, entry.name), out, limit);
    } else if (entry.isFile()) {
      out.push(path.relative(root, path.join(dir, entry.name)).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}
