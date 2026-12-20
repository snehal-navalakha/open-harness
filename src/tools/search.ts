import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../types/index.js";

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "__pycache__", ".venv", "venv", ".open-harness"]);

function globToRegex(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

function walkFiles(root: string, baseDir: string = root, results: string[] = [], limit = 2000): string[] {
  if (results.length >= limit) return results;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (results.length >= limit) break;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(root, path.join(baseDir, entry.name), results, limit);
    } else if (entry.isFile()) {
      results.push(path.relative(root, path.join(baseDir, entry.name)).replace(/\\/g, "/"));
    }
  }
  return results;
}

export function createSearchTools(): ToolDefinition[] {
  const globTool: ToolDefinition = {
    name: "glob",
    description: "Find files matching a glob pattern (e.g. 'src/**/*.ts', '**/*.json'). Ignores node_modules, .git, and build artifacts.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern relative to workspace." },
        limit: { type: "number", description: "Max files to return (default 200)." },
      },
      required: ["pattern"],
    },
    execute: async (args, ctx) => {
      const pattern = String(args.pattern || "**/*");
      const limit = Math.min(1000, Number(args.limit ?? 200));
      const regex = globToRegex(pattern);
      const all = walkFiles(ctx.workspace);
      const matched = all.filter((f) => regex.test(f)).sort().slice(0, limit);
      if (matched.length === 0) {
        return { output: `No files matched pattern: ${pattern}` };
      }
      return { output: matched.join("\n") };
    },
  };

  const grepTool: ToolDefinition = {
    name: "grep",
    description: "Search file contents with a regular expression across the workspace. Returns file:line:content matches.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for." },
        glob: { type: "string", description: "Optional file glob filter (e.g. '*.ts')." },
        case_insensitive: { type: "boolean", description: "Case-insensitive search (default false)." },
        max_results: { type: "number", description: "Max matching lines (default 100)." },
      },
      required: ["pattern"],
    },
    execute: async (args, ctx) => {
      const patternStr = String(args.pattern);
      const maxResults = Math.min(500, Number(args.max_results ?? 100));
      let regex: RegExp;
      try {
        regex = new RegExp(patternStr, args.case_insensitive ? "i" : "");
      } catch (err) {
        return { output: `Invalid regex: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }

      const fileFilter = args.glob ? globToRegex(String(args.glob)) : null;
      const files = walkFiles(ctx.workspace);
      const matches: string[] = [];

      for (const rel of files) {
        if (matches.length >= maxResults) break;
        if (fileFilter && !fileFilter.test(rel) && !fileFilter.test(path.basename(rel))) continue;
        const abs = path.join(ctx.workspace, rel);
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 1_000_000) continue; // skip large/binary files
          const content = fs.readFileSync(abs, "utf-8");
          if (content.includes("\0")) continue;
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              matches.push(`${rel}:${i + 1}: ${lines[i].slice(0, 300)}`);
              if (matches.length >= maxResults) break;
            }
          }
        } catch {
          // ignore unreadable files
        }
      }

      if (matches.length === 0) {
        return { output: `No matches found for /${patternStr}/` };
      }
      return { output: matches.join("\n") };
    },
  };

  const repoMapTool: ToolDefinition = {
    name: "repo_map",
    description: "Generate a compact structural map of the repository showing key files and exported symbols (classes, functions, interfaces).",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        max_files: { type: "number", description: "Max files to index (default 60)." },
      },
    },
    execute: async (args, ctx) => {
      const maxFiles = Math.min(200, Number(args.max_files ?? 60));
      const files = walkFiles(ctx.workspace).sort().slice(0, maxFiles);
      const symbolRegex = /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|def|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/;
      const lines: string[] = [];

      for (const rel of files) {
        const abs = path.join(ctx.workspace, rel);
        const symbols: string[] = [];
        try {
          const content = fs.readFileSync(abs, "utf-8");
          if (!content.includes("\0") && content.length < 200_000) {
            for (const line of content.split(/\r?\n/)) {
              const m = line.match(symbolRegex);
              if (m && symbols.length < 10) {
                symbols.push(m[1]);
              }
            }
          }
        } catch {
          // ignore
        }
        lines.push(symbols.length ? `${rel}  [${symbols.join(", ")}]` : rel);
      }

      return { output: lines.join("\n") || "(empty workspace)" };
    },
  };

  return [globTool, grepTool, repoMapTool];
}
