import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CheckpointEntry } from "../types/index.js";

export class CheckpointManager {
  private readonly workspace: string;
  private readonly checkpoints: CheckpointEntry[] = [];
  private activeCheckpoint: CheckpointEntry | null = null;

  constructor(workspace: string, initial: CheckpointEntry[] = []) {
    this.workspace = fs.existsSync(workspace) ? fs.realpathSync(workspace) : path.resolve(workspace);
    this.checkpoints = [...initial];
  }

  beginTurn(label: string): CheckpointEntry {
    const entry: CheckpointEntry = {
      id: `chk_${crypto.randomBytes(4).toString("hex")}`,
      label: label.slice(0, 80),
      timestamp: Date.now(),
      files: {},
    };
    this.activeCheckpoint = entry;
    return entry;
  }

  async recordBeforeWrite(filePath: string): Promise<void> {
    if (!this.activeCheckpoint) {
      this.beginTurn("manual-edit");
    }
    const abs = path.resolve(this.workspace, filePath);
    let probe = abs;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const canonicalAbs = fs.existsSync(probe)
      ? path.join(fs.realpathSync(probe), path.relative(probe, abs))
      : abs;
    const rel = path.relative(this.workspace, canonicalAbs);
    if (rel.startsWith("..")) return;
    if (Object.prototype.hasOwnProperty.call(this.activeCheckpoint!.files, rel)) {
      return; // Already captured original state for this turn
    }

    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      this.activeCheckpoint!.files[rel] = `base64:${fs.readFileSync(abs).toString("base64")}`;
    } else {
      this.activeCheckpoint!.files[rel] = null;
    }
  }

  commitTurn(): CheckpointEntry | null {
    const entry = this.activeCheckpoint;
    this.activeCheckpoint = null;
    if (entry && Object.keys(entry.files).length > 0) {
      this.checkpoints.push(entry);
      return entry;
    }
    return null;
  }

  list(): CheckpointEntry[] {
    return [...this.checkpoints];
  }

  rewind(checkpointId?: string): { restored: string[]; deleted: string[]; checkpoint: CheckpointEntry } {
    if (this.checkpoints.length === 0) {
      throw new Error("No checkpoints available to rewind.");
    }

    const idx = checkpointId
      ? this.checkpoints.findIndex((c) => c.id === checkpointId)
      : this.checkpoints.length - 1;

    if (idx === -1) {
      throw new Error(`Checkpoint not found: ${checkpointId}`);
    }

    // Rewind from newest back to target idx inclusive
    const toUndo = this.checkpoints.splice(idx).reverse();
    const restored: string[] = [];
    const deleted: string[] = [];

    for (const chk of toUndo) {
      for (const [rel, originalContent] of Object.entries(chk.files)) {
        const abs = path.join(this.workspace, rel);
        if (originalContent === null) {
          if (fs.existsSync(abs)) {
            fs.unlinkSync(abs);
            deleted.push(rel);
          }
        } else {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (originalContent.startsWith("base64:")) {
            fs.writeFileSync(abs, Buffer.from(originalContent.slice(7), "base64"));
          } else {
            fs.writeFileSync(abs, originalContent, "utf-8");
          }
          restored.push(rel);
        }
      }
    }

    return {
      restored: [...new Set(restored)],
      deleted: [...new Set(deleted)],
      checkpoint: toUndo[toUndo.length - 1],
    };
  }
}
