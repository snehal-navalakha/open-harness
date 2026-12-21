import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getGlobalConfigDir } from "../config/config.js";
import type { HarnessConfig, SessionMetadata, SessionState } from "../types/index.js";

export class SessionStore {
  private readonly dir: string;

  constructor(baseDir?: string) {
    this.dir = baseDir || path.join(getGlobalConfigDir(), "sessions");
    fs.mkdirSync(this.dir, { recursive: true });
  }

  create(workspace: string, config: HarnessConfig, title = "New session"): SessionState {
    const now = Date.now();
    const id = `sess_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const state: SessionState = {
      metadata: {
        id,
        title,
        workspace: path.resolve(workspace),
        provider: config.provider,
        model: config.model,
        permissionMode: config.permissionMode,
        sandboxMode: config.sandboxMode,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 },
      },
      messages: [],
      tasks: [],
      checkpoints: [],
    };
    this.save(state);
    return state;
  }

  save(state: SessionState): void {
    state.metadata.updatedAt = Date.now();
    state.metadata.messageCount = state.messages.length;
    const file = this.filePath(state.metadata.id);
    const lines = [
      JSON.stringify({ type: "metadata", data: state.metadata }),
      JSON.stringify({ type: "tasks", data: state.tasks }),
      JSON.stringify({ type: "checkpoints", data: state.checkpoints }),
      ...state.messages.map((m) => JSON.stringify({ type: "message", data: m })),
    ];
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
  }

  load(sessionId: string): SessionState | null {
    const file = this.filePath(sessionId);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf-8").trim();
    if (!raw) return null;

    let metadata: SessionMetadata | null = null;
    let tasks: SessionState["tasks"] = [];
    let checkpoints: SessionState["checkpoints"] = [];
    const messages: SessionState["messages"] = [];

    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { type: string; data: unknown };
        if (entry.type === "metadata") metadata = entry.data as SessionMetadata;
        else if (entry.type === "tasks") tasks = entry.data as SessionState["tasks"];
        else if (entry.type === "checkpoints") checkpoints = entry.data as SessionState["checkpoints"];
        else if (entry.type === "message") messages.push(entry.data as SessionState["messages"][number]);
      } catch {
        // skip corrupted line
      }
    }

    if (!metadata) return null;
    return { metadata, messages, tasks, checkpoints };
  }

  list(): SessionMetadata[] {
    if (!fs.existsSync(this.dir)) return [];
    const files = fs.readdirSync(this.dir).filter((f) => f.endsWith(".jsonl"));
    const items: SessionMetadata[] = [];
    for (const f of files) {
      const id = f.replace(/\.jsonl$/, "");
      const loaded = this.load(id);
      if (loaded) items.push(loaded.metadata);
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  delete(sessionId: string): boolean {
    const file = this.filePath(sessionId);
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  }

  private filePath(sessionId: string): string {
    const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(this.dir, `${safeId}.jsonl`);
  }
}
