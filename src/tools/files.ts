import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../types/index.js";

function resolveSafePath(workspace: string, filePath: string): string {
  const realRoot = fs.existsSync(workspace) ? fs.realpathSync(workspace) : path.resolve(workspace);
  const abs = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(realRoot, filePath);
  const rel = path.relative(realRoot, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes workspace: ${filePath}`);
  }
  // Reject symlinks (existing or dangling) whose resolved target escapes workspace
  try {
    const lstat = fs.lstatSync(abs);
    if (lstat.isSymbolicLink()) {
      if (fs.existsSync(abs)) {
        const realTarget = fs.realpathSync(abs);
        const realTargetRel = path.relative(realRoot, realTarget);
        if (realTargetRel.startsWith("..") || path.isAbsolute(realTargetRel)) {
          throw new Error(`Symlink escapes workspace: ${filePath}`);
        }
      } else {
        const linkTarget = path.resolve(path.dirname(abs), fs.readlinkSync(abs));
        let linkProbe = linkTarget;
        while (!fs.existsSync(linkProbe)) {
          const parent = path.dirname(linkProbe);
          if (parent === linkProbe) break;
          linkProbe = parent;
        }
        const canonicalTarget = fs.existsSync(linkProbe)
          ? path.join(fs.realpathSync(linkProbe), path.relative(linkProbe, linkTarget))
          : linkTarget;
        const targetRel = path.relative(realRoot, canonicalTarget);
        if (targetRel.startsWith("..") || path.isAbsolute(targetRel)) {
          throw new Error(`Symlink escapes workspace: ${filePath}`);
        }
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
  // Check nearest existing ancestor for symlinks escaping workspace
  let probe = abs;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    const realRel = path.relative(realRoot, realProbe);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new Error(`Symlink escapes workspace: ${filePath}`);
    }
  }
  return abs;
}

export function createFileTools(): ToolDefinition[] {
  const readFile: ToolDefinition = {
    name: "read_file",
    description: "Read a file with line numbers. Supports optional 1-based offset and limit.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace (or absolute within workspace)." },
        offset: { type: "number", description: "1-based starting line number." },
        limit: { type: "number", description: "Maximum number of lines to return (default 300)." },
      },
      required: ["path"],
    },
    execute: async (args, ctx) => {
      try {
        const abs = resolveSafePath(ctx.workspace, String(args.path));
        if (!fs.existsSync(abs)) {
          return { output: `File not found: ${args.path}`, isError: true };
        }
        const stat = fs.statSync(abs);
        if (stat.isDirectory()) {
          const entries = fs.readdirSync(abs).sort();
          return { output: `Directory listing for ${args.path}:\n${entries.join("\n")}` };
        }
        const raw = fs.readFileSync(abs, "utf-8");
        const lines = raw.split(/\r?\n/);
        const start = Math.max(1, Number(args.offset ?? 1));
        const limit = Math.max(1, Math.min(2000, Number(args.limit ?? 300)));
        const slice = lines.slice(start - 1, start - 1 + limit);
        const numbered = slice.map((line, i) => `${String(start + i).padStart(5, " ")} | ${line}`).join("\n");
        const footer =
          start - 1 + slice.length < lines.length
            ? `\n... (${lines.length - (start - 1 + slice.length)} more lines; total ${lines.length} lines)`
            : "";
        return { output: `${numbered}${footer}` };
      } catch (err) {
        return { output: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  };

  const writeFile: ToolDefinition = {
    name: "write_file",
    description: "Create or overwrite a file in the workspace. Automatically creates parent directories and records a checkpoint.",
    category: "write",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace." },
        content: { type: "string", description: "Full file contents to write." },
      },
      required: ["path", "content"],
    },
    execute: async (args, ctx) => {
      try {
        const abs = resolveSafePath(ctx.workspace, String(args.path));
        await ctx.recordFileBeforeWrite(abs);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const content = String(args.content ?? "");
        fs.writeFileSync(abs, content, "utf-8");
        const lineCount = content.split(/\r?\n/).length;
        return {
          output: `Wrote ${args.path} (${lineCount} lines, ${Buffer.byteLength(content)} bytes).`,
          metadata: { path: path.relative(ctx.workspace, abs), lines: lineCount },
        };
      } catch (err) {
        return { output: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  };

  const editFile: ToolDefinition = {
    name: "edit_file",
    description: "Perform an exact search-and-replace edit in an existing file. Fails if old_string is missing or ambiguous unless replace_all is true.",
    category: "write",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace." },
        old_string: { type: "string", description: "Exact text to replace." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace all occurrences (default false)." },
      },
      required: ["path", "old_string", "new_string"],
    },
    execute: async (args, ctx) => {
      try {
        const abs = resolveSafePath(ctx.workspace, String(args.path));
        if (!fs.existsSync(abs)) {
          return { output: `File not found: ${args.path}`, isError: true };
        }
        const original = fs.readFileSync(abs, "utf-8");
        const oldStr = String(args.old_string);
        const newStr = String(args.new_string);
        const replaceAll = Boolean(args.replace_all);

        if (!oldStr) {
          return { output: "old_string must not be empty.", isError: true };
        }

        const occurrences = original.split(oldStr).length - 1;
        if (occurrences === 0) {
          return { output: `old_string not found in ${args.path}.`, isError: true };
        }
        if (occurrences > 1 && !replaceAll) {
          return {
            output: `old_string matched ${occurrences} times in ${args.path}. Provide more surrounding context or set replace_all=true.`,
            isError: true,
          };
        }

        await ctx.recordFileBeforeWrite(abs);
        const updated = replaceAll ? original.split(oldStr).join(newStr) : original.replace(oldStr, () => newStr);
        fs.writeFileSync(abs, updated, "utf-8");

        return {
          output: `Edited ${args.path} (${replaceAll ? occurrences : 1} replacement${occurrences > 1 && replaceAll ? "s" : ""}).`,
          metadata: { path: path.relative(ctx.workspace, abs), replacements: replaceAll ? occurrences : 1 },
        };
      } catch (err) {
        return { output: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  };

  const multiEdit: ToolDefinition = {
    name: "multi_edit",
    description: "Apply multiple exact search-and-replace edits sequentially to a single file atomically.",
    category: "write",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace." },
        edits: {
          type: "array",
          description: "Ordered list of { old_string, new_string } replacements.",
          items: {
            type: "object",
            properties: {
              old_string: { type: "string" },
              new_string: { type: "string" },
            },
            required: ["old_string", "new_string"],
          },
        },
      },
      required: ["path", "edits"],
    },
    execute: async (args, ctx) => {
      try {
        const abs = resolveSafePath(ctx.workspace, String(args.path));
        if (!fs.existsSync(abs)) {
          return { output: `File not found: ${args.path}`, isError: true };
        }
        const edits = args.edits as Array<{ old_string: string; new_string: string }>;
        if (!Array.isArray(edits) || edits.length === 0) {
          return { output: "edits must be a non-empty array.", isError: true };
        }

        let content = fs.readFileSync(abs, "utf-8");
        for (let i = 0; i < edits.length; i++) {
          const { old_string, new_string } = edits[i];
          const count = content.split(old_string).length - 1;
          if (count === 0) {
            return { output: `Edit #${i + 1} failed: old_string not found.`, isError: true };
          }
          if (count > 1) {
            return { output: `Edit #${i + 1} failed: old_string matched ${count} times (must be unique).`, isError: true };
          }
          content = content.replace(old_string, () => new_string);
        }

        await ctx.recordFileBeforeWrite(abs);
        fs.writeFileSync(abs, content, "utf-8");
        return { output: `Applied ${edits.length} edits to ${args.path}.` };
      } catch (err) {
        return { output: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  };

  return [readFile, writeFile, editFile, multiEdit];
}
