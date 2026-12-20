import { describe, expect, it } from "vitest";
import { PermissionGuard, redactSecrets } from "../src/core/permissions.js";

describe("PermissionGuard & secret redaction", () => {
  it("redacts API keys and tokens", () => {
    const raw = "ANTHROPIC_API_KEY=sk-ant-api03-1234567890abcdef1234567890 and ghp_abcdefghijklmnopqrstuvwxyz1234";
    const safe = redactSecrets(raw);
    expect(safe).not.toContain("sk-ant-api03");
    expect(safe).not.toContain("ghp_abcdef");
    expect(safe).toContain("[REDACTED]");
  });

  it("enforces denyCommands, plan mode, and ask approvals", async () => {
    const guard = new PermissionGuard({
      permissionMode: "yolo",
      allowCommands: ["npm test"],
      denyCommands: ["rm -rf /"],
    });

    const denied = await guard.check("bash", "shell", { command: "rm -rf /tmp && rm -rf /" });
    expect(denied.allowed).toBe(false);

    guard.setMode("plan");
    const planWrite = await guard.check("write_file", "write", { path: "x.ts" });
    expect(planWrite.allowed).toBe(false);
    const planRead = await guard.check("read_file", "read", { path: "x.ts" });
    expect(planRead.allowed).toBe(true);

    guard.setMode("ask");
    guard.setApprovalHandler(async (req) => req.toolName === "write_file");
    expect((await guard.check("write_file", "write", { path: "x.ts" })).allowed).toBe(true);
    expect((await guard.check("bash", "shell", { command: "echo hi" })).allowed).toBe(false);
  });
});
