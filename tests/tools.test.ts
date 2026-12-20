import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointManager } from "../src/sandbox/checkpoints.js";
import { ShellExecutor } from "../src/sandbox/executor.js";
import { createDefaultToolRegistry } from "../src/tools/registry.js";
import type { TaskItem, ToolContext } from "../src/types/index.js";

describe("built-in tools", () => {
  let tmpDir: string;
  let tasks: TaskItem[];
  let ctx: ToolContext;
  let shell: ShellExecutor;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-tools-"));
    tasks = [];
    const checkpoints = new CheckpointManager(tmpDir);
    shell = new ShellExecutor({ workspace: tmpDir, sandboxMode: "local", dockerImage: "open-harness-sandbox:latest" });
    ctx = {
      workspace: tmpDir,
      sessionId: "test-session",
      emit: () => {},
      recordFileBeforeWrite: (fp) => checkpoints.recordBeforeWrite(fp),
      getTasks: () => [...tasks],
      setTasks: (t) => {
        tasks = t;
      },
      spawnSubagent: async () => "subagent ok",
      executeShell: (cmd, opts) => shell.execute(cmd, opts),
      executeArgs: (bin, args, opts) => shell.executeArgs(bin, args, opts),
      getBackgroundOutput: (id) => shell.getBackgroundOutput(id),
      killBackground: (id) => shell.killBackground(id),
    };
  });

  afterEach(() => {
    shell.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes, reads, edits, and multi-edits files safely", async () => {
    const reg = createDefaultToolRegistry();
    const writeRes = await reg.get("write_file")!.execute({ path: "src/app.ts", content: "const a = 1;\nconst b = 2;\n" }, ctx);
    expect(writeRes.isError).toBeFalsy();

    const readRes = await reg.get("read_file")!.execute({ path: "src/app.ts" }, ctx);
    expect(readRes.output).toContain("1 | const a = 1;");
    expect(readRes.output).toContain("2 | const b = 2;");

    const editRes = await reg.get("edit_file")!.execute({ path: "src/app.ts", old_string: "const a = 1;", new_string: "const a = 10;" }, ctx);
    expect(editRes.isError).toBeFalsy();

    const multiRes = await reg.get("multi_edit")!.execute(
      {
        path: "src/app.ts",
        edits: [
          { old_string: "const a = 10;", new_string: "export const a = 10;" },
          { old_string: "const b = 2;", new_string: "export const b = 20;" },
        ],
      },
      ctx
    );
    expect(multiRes.isError).toBeFalsy();
    expect(fs.readFileSync(path.join(tmpDir, "src/app.ts"), "utf-8")).toBe("export const a = 10;\nexport const b = 20;\n");

    const escapeRes = await reg.get("read_file")!.execute({ path: "../../etc/passwd" }, ctx);
    expect(escapeRes.isError).toBe(true);
  });

  it("globs, greps, and builds a repo map", async () => {
    const reg = createDefaultToolRegistry();
    fs.mkdirSync(path.join(tmpDir, "lib"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "lib/math.ts"), "export function add(a: number, b: number) {\n  return a + b;\n}\n");
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# Demo\n");

    const globRes = await reg.get("glob")!.execute({ pattern: "**/*.ts" }, ctx);
    expect(globRes.output).toContain("lib/math.ts");
    expect(globRes.output).not.toContain("README.md");

    const grepRes = await reg.get("grep")!.execute({ pattern: "function add" }, ctx);
    expect(grepRes.output).toContain("lib/math.ts:1:");

    const mapRes = await reg.get("repo_map")!.execute({}, ctx);
    expect(mapRes.output).toContain("lib/math.ts  [add]");
  });

  it("executes shell commands, manages tasks, and persists memory", async () => {
    const reg = createDefaultToolRegistry();
    const bashRes = await reg.get("bash")!.execute({ command: "echo hello-harness" }, ctx);
    expect(bashRes.isError).toBe(false);
    expect(bashRes.output).toContain("hello-harness");

    await reg.get("task_write")!.execute({ tasks: [{ id: "t1", title: "Build feature", status: "in_progress" }] }, ctx);
    const listRes = await reg.get("task_list")!.execute({}, ctx);
    expect(listRes.output).toContain("[in_progress] t1: Build feature");

    await reg.get("memory_write")!.execute({ note: "Run vitest for tests" }, ctx);
    const memRes = await reg.get("memory_read")!.execute({}, ctx);
    expect(memRes.output).toContain("Run vitest for tests");
  });
});
