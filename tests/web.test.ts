import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/config.js";
import { SessionStore } from "../src/core/session.js";
import { startWebServer, type WebServerHandle } from "../src/web/server.js";

describe("Web Studio HTTP & SSE API", () => {
  let tmpDir: string;
  let storeDir: string;
  let handle: WebServerHandle;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-web-"));
    storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-web-store-"));
    fs.writeFileSync(path.join(tmpDir, "sample.txt"), "hello studio", "utf-8");

    const config = loadConfig(tmpDir, { provider: "mock", permissionMode: "yolo" });
    handle = await startWebServer({
      workspace: tmpDir,
      config,
      port: 0,
      sessionStore: new SessionStore(storeDir),
    });
  });

  afterEach(async () => {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  });

  it("serves health, files, sessions, and streaming chat SSE", async () => {
    const base = `http://127.0.0.1:${handle.port}`;
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);

    const files = await fetch(`${base}/api/files`).then((r) => r.json());
    expect(files.files).toContain("sample.txt");

    const created = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Test Session" }),
    }).then((r) => r.json());
    const id = created.session.metadata.id;

    const chatRes = await fetch(`${base}/api/sessions/${id}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "list files" }),
    });
    const sseText = await chatRes.text();
    expect(sseText).toContain("event: tool_start");
    expect(sseText).toContain("event: done");
  });
});
