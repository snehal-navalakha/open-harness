import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointManager } from "../src/sandbox/checkpoints.js";

describe("CheckpointManager", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "open-harness-chk-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("restores modified files and removes newly created files on rewind", async () => {
    const existing = path.join(tmpDir, "a.txt");
    const created = path.join(tmpDir, "b.txt");
    fs.writeFileSync(existing, "original", "utf-8");

    const mgr = new CheckpointManager(tmpDir);
    mgr.beginTurn("edit files");
    await mgr.recordBeforeWrite(existing);
    fs.writeFileSync(existing, "modified", "utf-8");
    await mgr.recordBeforeWrite(created);
    fs.writeFileSync(created, "brand new", "utf-8");
    const chk = mgr.commitTurn();

    expect(chk).not.toBeNull();
    expect(mgr.list()).toHaveLength(1);

    const res = mgr.rewind();
    expect(res.restored).toContain("a.txt");
    expect(res.deleted).toContain("b.txt");
    expect(fs.readFileSync(existing, "utf-8")).toBe("original");
    expect(fs.existsSync(created)).toBe(false);
  });
});
