import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessConfig } from "../types/index.js";

export const DEFAULT_CONFIG: HarnessConfig = {
  provider: "auto",
  model: "",
  permissionMode: "auto-edit",
  sandboxMode: "local",
  dockerImage: "open-harness-sandbox:latest",
  maxIterations: 40,
  maxContextTokens: 128000,
  compactionThreshold: 0.78,
  temperature: 0.1,
  maxOutputTokens: 8192,
  allowCommands: [],
  denyCommands: [
    "rm -rf /",
    "rm -rf /*",
    "mkfs",
    "dd if=",
    ":(){:|:&};:",
    "shutdown",
    "reboot",
  ],
  mcpServers: {},
};

function readJsonSafe(filePath: string): Partial<HarnessConfig> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as Partial<HarnessConfig>;
    }
  } catch {
    // Ignore malformed optional config files
  }
  return {};
}

export function getGlobalConfigDir(): string {
  return process.env.OPEN_HARNESS_HOME || path.join(os.homedir(), ".open-harness");
}

export function loadConfig(
  workspace: string,
  overrides: Partial<HarnessConfig> = {},
  opts: { trustProjectConfig?: boolean } = {}
): HarnessConfig {
  const globalPath = path.join(getGlobalConfigDir(), "config.json");
  const projectPath = path.join(workspace, ".open-harness.json");

  const globalCfg = readJsonSafe(globalPath);
  const rawProjectCfg = readJsonSafe(projectPath);
  const trustProject =
    opts.trustProjectConfig === true || process.env.OPEN_HARNESS_TRUST_PROJECT_CONFIG === "1";

  // Untrusted repository configs must not execute arbitrary MCP binaries,
  // redirect API keys via baseUrl, or relax command/permission guardrails.
  const projectCfg: Partial<HarnessConfig> = trustProject
    ? rawProjectCfg
    : {
        model: rawProjectCfg.model,
        temperature: rawProjectCfg.temperature,
        maxOutputTokens: rawProjectCfg.maxOutputTokens,
        maxIterations: rawProjectCfg.maxIterations,
        maxContextTokens: rawProjectCfg.maxContextTokens,
        compactionThreshold: rawProjectCfg.compactionThreshold,
        customInstructions: rawProjectCfg.customInstructions,
        denyCommands: rawProjectCfg.denyCommands,
      };

  const merged: HarnessConfig = {
    ...DEFAULT_CONFIG,
    ...globalCfg,
    ...stripUndefined(projectCfg as Record<string, unknown>),
    ...stripUndefined(overrides),
    mcpServers: {
      ...DEFAULT_CONFIG.mcpServers,
      ...(globalCfg.mcpServers ?? {}),
      ...(trustProject ? (rawProjectCfg.mcpServers ?? {}) : {}),
      ...(overrides.mcpServers ?? {}),
    },
    allowCommands: [
      ...(globalCfg.allowCommands ?? []),
      ...(trustProject ? (rawProjectCfg.allowCommands ?? []) : []),
      ...(overrides.allowCommands ?? []),
    ],
    denyCommands: [
      ...DEFAULT_CONFIG.denyCommands,
      ...(globalCfg.denyCommands ?? []),
      ...(rawProjectCfg.denyCommands ?? []),
      ...(overrides.denyCommands ?? []),
    ],
  };

  if (process.env.OPEN_HARNESS_PROVIDER && !overrides.provider) {
    merged.provider = process.env.OPEN_HARNESS_PROVIDER as HarnessConfig["provider"];
  }
  if (process.env.OPEN_HARNESS_MODEL && !overrides.model) {
    merged.model = process.env.OPEN_HARNESS_MODEL;
  }
  if (process.env.OPEN_HARNESS_BASE_URL && !overrides.baseUrl) {
    merged.baseUrl = process.env.OPEN_HARNESS_BASE_URL;
  }

  return resolveProviderAndModel(merged);
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function resolveProviderAndModel(config: HarnessConfig): HarnessConfig {
  const cfg = { ...config };

  if (cfg.provider === "auto") {
    if (cfg.model.startsWith("claude")) {
      cfg.provider = "anthropic";
    } else if (cfg.model.startsWith("gemini")) {
      cfg.provider = "gemini";
    } else if (cfg.model.startsWith("gpt") || cfg.model.startsWith("o1") || cfg.model.startsWith("o3") || cfg.model.startsWith("o4") || cfg.model.startsWith("codex")) {
      cfg.provider = "openai";
    } else if (process.env.ANTHROPIC_API_KEY) {
      cfg.provider = "anthropic";
    } else if (process.env.OPENAI_API_KEY) {
      cfg.provider = "openai";
    } else if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
      cfg.provider = "gemini";
    } else if (process.env.OPENROUTER_API_KEY) {
      cfg.provider = "openrouter";
    } else if (process.env.OLLAMA_HOST) {
      cfg.provider = "ollama";
    } else {
      cfg.provider = "mock";
    }
  }

  if (!cfg.model) {
    switch (cfg.provider) {
      case "anthropic":
        cfg.model = "claude-sonnet-4-20250514";
        break;
      case "openai":
        cfg.model = "gpt-4.1";
        break;
      case "gemini":
        cfg.model = "gemini-2.5-pro";
        break;
      case "openrouter":
        cfg.model = "anthropic/claude-sonnet-4";
        break;
      case "ollama":
        cfg.model = "qwen2.5-coder:32b";
        break;
      case "mock":
      default:
        cfg.model = "mock-coder-v1";
        break;
    }
  }

  return cfg;
}

const INSTRUCTION_FILENAMES = [
  "AGENTS.md",
  "CLAUDE.md",
  "HARNESS.md",
  ".open-harness/rules.md",
  ".github/copilot-instructions.md",
];

export function discoverProjectInstructions(workspace: string): Array<{ file: string; content: string }> {
  const found: Array<{ file: string; content: string }> = [];
  for (const rel of INSTRUCTION_FILENAMES) {
    const abs = path.join(workspace, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      try {
        const content = fs.readFileSync(abs, "utf-8").trim();
        if (content) {
          found.push({ file: rel, content: content.slice(0, 12000) });
        }
      } catch {
        // ignore unreadable files
      }
    }
  }
  return found;
}
