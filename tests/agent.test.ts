import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/config.js";
import { CodingAgent } from "../src/core/agent.js";
import { SessionStore } from "../src/core/session.js";
import { MockProvider } from "../src/providers/mock.js";
import type { AgentEvent } from "../src/types/index.js";

describe("CodingAgent end-to-end loop", () => {
  let tmpDir: string;
  let storeDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-agent-"));
    storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-store-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  });

  it("executes multi-turn tool calls, persists sessions, creates checkpoints, and rewinds", async () => {
    const provider = new MockProvider([
      {
        thinking: "Creating hello.txt first.",
        toolCalls: [
          { id: "c1", name: "write_file", arguments: { path: "hello.txt", content: "hello world\n" } },
        ],
      },
      {
        toolCalls: [
          { id: "c2", name: "read_file", arguments: { path: "hello.txt" } },
        ],
      },
      {
        text: "Created and verified hello.txt.",
      },
    ]);

    const config = loadConfig(tmpDir, { provider: "mock", permissionMode: "yolo" });
    const store = new SessionStore(storeDir);
    const agent = new CodingAgent({ workspace: tmpDir, config, provider, sessionStore: store });

    const events: AgentEvent[] = [];
    agent.on((e) => events.push(e));

    const reply = await agent.run("Create hello.txt and verify it");
    expect(reply).toBe("Created and verified hello.txt.");
    expect(fs.readFileSync(path.join(tmpDir, "hello.txt"), "utf-8")).toBe("hello world\n");
    expect(events.some((e) => e.type === "checkpoint_created")).toBe(true);

    // Session persistence check
    const loaded = store.load(agent.session.metadata.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.messages.length).toBeGreaterThanOrEqual(4);

    // Rewind restores workspace
    const rewound = agent.rewind();
    expect(rewound.deleted).toContain("hello.txt");
    expect(fs.existsSync(path.join(tmpDir, "hello.txt"))).toBe(false);

    agent.dispose();
  });

  it("supports delegated subagent execution", async () => {
    const provider = new MockProvider([
      {
        toolCalls: [
          { id: "s1", name: "spawn_subagent", arguments: { prompt: "Summarize workspace" } },
        ],
      },
      {
        text: "Subagent report: clean workspace.",
      },
      {
        text: "Parent received subagent report.",
      },
    ]);

    const config = loadConfig(tmpDir, { provider: "mock", permissionMode: "yolo" });
    const store = new SessionStore(storeDir);
    const agent = new CodingAgent({ workspace: tmpDir, config, provider, sessionStore: store });

    const res = await agent.run("Delegate workspace check");
    expect(res).toBe("Parent received subagent report.");
    agent.dispose();
  });
});
