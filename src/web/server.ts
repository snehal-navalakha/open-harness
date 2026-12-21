import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleSlashCommand } from "../cli/commands.js";
import { CodingAgent } from "../core/agent.js";
import { redactSecrets } from "../core/permissions.js";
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
  host?: string;
  authToken?: string;
  sessionStore?: SessionStore;
  provider?: LLMProvider;
}): Promise<WebServerHandle> {
  const workspace = fs.existsSync(opts.workspace)
    ? fs.realpathSync(opts.workspace)
    : path.resolve(opts.workspace);
  const host = opts.host || process.env.OPEN_HARNESS_WEB_HOST || "127.0.0.1";
  const authToken = opts.authToken || process.env.OPEN_HARNESS_WEB_TOKEN || "";
  const store = opts.sessionStore ?? new SessionStore();
  const agents = new Map<string, CodingAgent>();

  function isWorkspaceSession(sessionWorkspace: string): boolean {
    const normalized = fs.existsSync(sessionWorkspace)
      ? fs.realpathSync(sessionWorkspace)
      : path.resolve(sessionWorkspace);
    return normalized === workspace;
  }

  function listWorkspaceSessions() {
    return store.list().filter((s) => isWorkspaceSession(s.workspace));
  }

  function getOrCreateAgent(sessionId?: string): CodingAgent | null {
    if (sessionId && agents.has(sessionId)) {
      const cached = agents.get(sessionId)!;
      if (!cached.isBusy()) {
        const disk = store.load(sessionId);
        if (disk && isWorkspaceSession(disk.metadata.workspace) && disk.metadata.updatedAt > cached.session.metadata.updatedAt) {
          cached.dispose();
          agents.delete(sessionId);
        } else {
          return cached;
        }
      } else {
        return cached;
      }
    }
    if (sessionId) {
      const existing = store.load(sessionId);
      if (!existing || !isWorkspaceSession(existing.metadata.workspace)) {
        return null;
      }
      const savedProvider = (existing.metadata.provider as HarnessConfig["provider"]) || opts.config.provider;
      const providerChanged = savedProvider !== opts.config.provider;
      const agent = new CodingAgent({
        workspace,
        config: {
          ...opts.config,
          provider: savedProvider,
          apiKey: providerChanged ? undefined : opts.config.apiKey,
          baseUrl: providerChanged ? undefined : opts.config.baseUrl,
          permissionMode: existing.metadata.permissionMode,
          model: existing.metadata.model,
        },
        launchConfig: {
          provider: opts.config.provider,
          apiKey: opts.config.apiKey,
          baseUrl: opts.config.baseUrl,
        },
        provider: providerChanged ? undefined : opts.provider,
        sessionStore: store,
        session: existing,
      });
      agents.set(agent.session.metadata.id, agent);
      return agent;
    }
    const agent = new CodingAgent({
      workspace,
      config: opts.config,
      provider: opts.provider,
      sessionStore: store,
    });
    agents.set(agent.session.metadata.id, agent);
    return agent;
  }

  // Ensure at least one session exists for this workspace
  if (listWorkspaceSessions().length === 0) {
    getOrCreateAgent();
  }

  const publicHtmlPath = path.join(__dirname, "public", "index.html");

  const server = http.createServer(async (req, res) => {
    try {
      let url: URL;
      try {
        url = new URL(req.url || "/", "http://localhost");
      } catch {
        return sendJson(res, 400, { error: "Invalid request URL" });
      }
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (authToken && pathname.startsWith("/api/")) {
        const authHeader = req.headers.authorization || "";
        if (authHeader !== `Bearer ${authToken}`) {
          return sendJson(res, 401, { error: "Unauthorized" });
        }
      }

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
        return sendJson(res, 200, { sessions: listWorkspaceSessions() });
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
          const cached = agents.get(id);
          if (cached?.isBusy()) {
            return sendJson(res, 200, { session: cached.session });
          }
          const loaded = store.load(id);
          if (!loaded || !isWorkspaceSession(loaded.metadata.workspace)) {
            return sendJson(res, 404, { error: "Session not found" });
          }
          return sendJson(res, 200, { session: loaded });
        }
        if (req.method === "DELETE") {
          const existing = store.load(id);
          if (!existing || !isWorkspaceSession(existing.metadata.workspace)) {
            return sendJson(res, 404, { error: "Session not found" });
          }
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
        if (!agent) return sendJson(res, 404, { error: "Session not found" });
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
        if (!agent) return sendJson(res, 404, { error: "Session not found" });
        const checkpointId = typeof body.checkpointId === "string" ? body.checkpointId : undefined;
        const checkpoints = agent.checkpoints.list();
        if (checkpoints.length === 0) {
          return sendJson(res, 400, { error: "No checkpoints available to rewind." });
        }
        if (checkpointId && !checkpoints.some((c) => c.id === checkpointId)) {
          return sendJson(res, 404, { error: `Checkpoint not found: ${checkpointId}` });
        }
        const result = agent.rewind(checkpointId);
        return sendJson(res, 200, { result, checkpoints: agent.checkpoints.list() });
      }

      const chatMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/chat$/);
      if (chatMatch && req.method === "POST") {
        const id = decodeURIComponent(chatMatch[1]);
        const body = await readBody(req);
        const message = String(body.message ?? "").trim();
        if (!message) return sendJson(res, 400, { error: "message is required" });

        const agent = getOrCreateAgent(id);
        if (!agent) return sendJson(res, 404, { error: "Session not found" });
        if (agent.isBusy()) {
          return sendJson(res, 409, { error: "A run is already in progress for this session." });
        }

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
          const reply = redactSecrets(cmdRes.output ?? "");
          if (message.trim().toLowerCase() !== "/clear") {
            agent.session.messages.push(
              { id: `msg_${Date.now()}_u`, role: "user", content: message, timestamp: Date.now() },
              { id: `msg_${Date.now()}_a`, role: "assistant", content: reply, timestamp: Date.now() }
            );
          }
          if (store.load(id)) {
            store.save(agent.session);
          }
          sendEvent("text_delta", { type: "text_delta", text: reply });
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
        const lexicalRel = path.relative(workspace, abs);
        if (lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
          return sendJson(res, 403, { error: "Access denied" });
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return sendJson(res, 404, { error: "File not found" });
        }
        const realAbs = fs.realpathSync(abs);
        const realRel = path.relative(workspace, realAbs);
        if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
          return sendJson(res, 403, { error: "Access denied: symlink escapes workspace" });
        }
        const content = fs.readFileSync(realAbs, "utf-8");
        return sendJson(res, 200, { path: rel, content: content.slice(0, 200_000) });
      }

      if (req.method === "GET" && pathname === "/api/diff") {
        const defaultId = listWorkspaceSessions()[0]?.id;
        const agent = getOrCreateAgent(defaultId) ?? getOrCreateAgent()!;
        const [statusRes, diffRes] = await Promise.all([
          agent.shell.executeArgs("git", ["status", "-sb"]),
          agent.shell.executeArgs("git", ["diff"]),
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
        const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
        const agent = requestedSessionId
          ? getOrCreateAgent(requestedSessionId)
          : getOrCreateAgent(listWorkspaceSessions()[0]?.id);
        if (!agent) return sendJson(res, 404, { error: "Session not found" });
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
    server.listen(opts.port ?? 4321, host, () => resolve());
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
