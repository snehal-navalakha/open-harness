import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import type { SandboxMode } from "../types/index.js";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  backgroundId?: string;
}

interface BackgroundProcess {
  id: string;
  command: string;
  child: ChildProcess;
  output: string;
  running: boolean;
  exitCode: number | null;
}

export class ShellExecutor {
  private readonly workspace: string;
  private readonly sandboxMode: SandboxMode;
  private readonly dockerImage: string;
  private readonly bgProcesses = new Map<string, BackgroundProcess>();
  private readonly activeChildren = new Set<ChildProcess>();

  constructor(opts: { workspace: string; sandboxMode: SandboxMode; dockerImage: string }) {
    this.workspace = path.resolve(opts.workspace);
    this.sandboxMode = opts.sandboxMode;
    this.dockerImage = opts.dockerImage;
  }

  async execute(
    command: string,
    opts: { cwd?: string; timeoutMs?: number; background?: boolean } = {}
  ): Promise<ExecResult> {
    const cwd = opts.cwd ? path.resolve(this.workspace, opts.cwd) : this.workspace;
    const timeoutMs = opts.timeoutMs ?? 60_000;

    const { bin, args, spawnCwd } = this.buildSpawnCommand(command, cwd);

    if (opts.background) {
      const id = `bg_${crypto.randomBytes(4).toString("hex")}`;
      const child = spawn(bin, args, {
        cwd: spawnCwd,
        env: { ...process.env, TERM: "dumb" },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });

      const entry: BackgroundProcess = {
        id,
        command,
        child,
        output: "",
        running: true,
        exitCode: null,
      };

      const append = (chunk: Buffer) => {
        entry.output += chunk.toString("utf-8");
        if (entry.output.length > 200_000) {
          entry.output = entry.output.slice(-150_000);
        }
      };

      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.on("close", (code) => {
        entry.running = false;
        entry.exitCode = code ?? 0;
      });
      child.on("error", (err) => {
        entry.output += `\n[process error: ${err.message}]`;
        entry.running = false;
        entry.exitCode = 1;
      });

      this.bgProcesses.set(id, entry);
      return { stdout: `Started background process ${id}: ${command}`, stderr: "", exitCode: 0, backgroundId: id };
    }

    return this.runProcess(bin, args, spawnCwd, timeoutMs);
  }

  async executeArgs(
    program: string,
    argv: string[],
    opts: { cwd?: string; timeoutMs?: number } = {}
  ): Promise<ExecResult> {
    const cwd = opts.cwd ? path.resolve(this.workspace, opts.cwd) : this.workspace;
    const timeoutMs = opts.timeoutMs ?? 60_000;
    if (this.sandboxMode === "docker") {
      const rel = path.relative(this.workspace, cwd).replace(/\\/g, "/");
      const containerWorkdir = rel && !rel.startsWith("..") ? `/workspace/${rel}` : "/workspace";
      return this.runProcess(
        "docker",
        [
          "run",
          "--rm",
          "--network",
          "none",
          "--memory",
          "2g",
          "--cpus",
          "2",
          "-v",
          `${this.workspace}:/workspace`,
          "-w",
          containerWorkdir,
          this.dockerImage,
          program,
          ...argv,
        ],
        this.workspace,
        timeoutMs
      );
    }
    return this.runProcess(program, argv, cwd, timeoutMs);
  }

  private runProcess(bin: string, args: string[], spawnCwd: string, timeoutMs: number): Promise<ExecResult> {
    return new Promise<ExecResult>((resolve) => {
      const child = spawn(bin, args, {
        cwd: spawnCwd,
        env: { ...process.env, TERM: "dumb" },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      this.activeChildren.add(child);

      let stdout = "";
      let stderr = "";
      let finished = false;

      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          this.killProcessTree(child, "SIGTERM");
          setTimeout(() => this.killProcessTree(child, "SIGKILL"), 2000).unref();
          resolve({
            stdout,
            stderr: `${stderr}\n[Command timed out after ${timeoutMs}ms]`.trim(),
            exitCode: 124,
          });
        }
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf-8");
        if (stdout.length > 200_000) stdout = stdout.slice(0, 200_000) + "\n...[truncated]";
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8");
        if (stderr.length > 100_000) stderr = stderr.slice(0, 100_000) + "\n...[truncated]";
      });

      child.on("error", (err) => {
        this.activeChildren.delete(child);
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          resolve({ stdout, stderr: err.message, exitCode: 1 });
        }
      });

      child.on("close", (code) => {
        this.activeChildren.delete(child);
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          resolve({ stdout, stderr, exitCode: code ?? 0 });
        }
      });
    });
  }

  private killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
    try {
      if (process.platform !== "win32" && child.pid) {
        process.kill(-child.pid, signal);
      } else {
        child.kill(signal);
      }
    } catch {
      try {
        child.kill(signal);
      } catch {
        // already exited
      }
    }
  }

  getBackgroundOutput(id: string): { output: string; running: boolean; exitCode: number | null } {
    const entry = this.bgProcesses.get(id);
    if (!entry) {
      return { output: `No background process found with id: ${id}`, running: false, exitCode: null };
    }
    return { output: entry.output, running: entry.running, exitCode: entry.exitCode };
  }

  killBackground(id: string): boolean {
    const entry = this.bgProcesses.get(id);
    if (!entry) return false;
    if (entry.running) {
      this.killProcessTree(entry.child, "SIGTERM");
      setTimeout(() => this.killProcessTree(entry.child, "SIGKILL"), 2000).unref();
      entry.running = false;
    }
    this.bgProcesses.delete(id);
    return true;
  }

  dispose(): void {
    for (const child of this.activeChildren) {
      this.killProcessTree(child, "SIGTERM");
    }
    this.activeChildren.clear();
    for (const [id] of this.bgProcesses) {
      this.killBackground(id);
    }
  }

  private buildSpawnCommand(command: string, cwd: string): { bin: string; args: string[]; spawnCwd: string } {
    if (this.sandboxMode === "docker") {
      const rel = path.relative(this.workspace, cwd).replace(/\\/g, "/");
      const containerWorkdir = rel && !rel.startsWith("..") ? `/workspace/${rel}` : "/workspace";
      return {
        bin: "docker",
        args: [
          "run",
          "--rm",
          "--network",
          "none",
          "--memory",
          "2g",
          "--cpus",
          "2",
          "-v",
          `${this.workspace}:/workspace`,
          "-w",
          containerWorkdir,
          this.dockerImage,
          "bash",
          "-lc",
          command,
        ],
        spawnCwd: this.workspace,
      };
    }

    return {
      bin: process.platform === "win32" ? "cmd.exe" : "bash",
      args: process.platform === "win32" ? ["/c", command] : ["-lc", command],
      spawnCwd: cwd,
    };
  }
}
