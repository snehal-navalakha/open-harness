import type { ApprovalHandler, ApprovalRequest, HarnessConfig, PermissionMode, ToolCategory } from "../types/index.js";

const SECRET_PATTERNS: RegExp[] = [
  /(sk-[A-Za-z0-9_-]{20,})/g,
  /(sk-ant-[A-Za-z0-9_-]{20,})/g,
  /(ghp_[A-Za-z0-9]{20,})/g,
  /(gho_[A-Za-z0-9]{20,})/g,
  /(AIza[0-9A-Za-z\-_]{30,})/g,
  /(AKIA[0-9A-Z]{16})/g,
  /((?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?)([A-Za-z0-9_\-.]{16,})(["']?)/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...matches) => {
      if (matches.length >= 4 && typeof matches[2] === "string" && typeof matches[3] === "string") {
        return `${matches[1]}[REDACTED]${matches[3]}`;
      }
      return "[REDACTED]";
    });
  }
  return out;
}

export interface PermissionDecision {
  allowed: boolean;
  reason?: string;
}

export class PermissionGuard {
  private mode: PermissionMode;
  private readonly allowCommands: string[];
  private readonly denyCommands: string[];
  private approvalHandler?: ApprovalHandler;

  constructor(config: Pick<HarnessConfig, "permissionMode" | "allowCommands" | "denyCommands">, approvalHandler?: ApprovalHandler) {
    this.mode = config.permissionMode;
    this.allowCommands = config.allowCommands;
    this.denyCommands = config.denyCommands;
    this.approvalHandler = approvalHandler;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  setApprovalHandler(handler?: ApprovalHandler): void {
    this.approvalHandler = handler;
  }

  getApprovalHandler(): ApprovalHandler | undefined {
    return this.approvalHandler;
  }

  async check(toolName: string, category: ToolCategory, args: Record<string, unknown>): Promise<PermissionDecision> {
    if (category === "shell" && typeof args.command === "string") {
      const cmd = args.command.trim();
      for (const denied of this.denyCommands) {
        if (denied && cmd.includes(denied)) {
          return { allowed: false, reason: `Blocked by denyCommands policy: matched "${denied}"` };
        }
      }
    }

    if (category === "read" || category === "meta") {
      return { allowed: true };
    }

    if (this.mode === "plan") {
      return {
        allowed: false,
        reason: `Tool "${toolName}" (${category}) is disabled in plan mode. Switch mode with /mode auto-edit or /mode yolo to apply changes.`,
      };
    }

    if (this.mode === "yolo") {
      return { allowed: true };
    }

    if (this.mode === "auto-edit" && (category === "write" || category === "agent" || category === "web")) {
      return { allowed: true };
    }

    if (category === "shell" && typeof args.command === "string") {
      const cmd = args.command.trim();
      const hasShellChaining = /[;&|`$<>()\r\n]/.test(cmd);
      if (
        !hasShellChaining &&
        this.allowCommands.some((prefix) => {
          const p = prefix.trim();
          return Boolean(p) && (cmd === p || cmd.startsWith(`${p} `));
        })
      ) {
        return { allowed: true };
      }
    }

    if (!this.approvalHandler) {
      // Non-interactive default: allow in auto-edit, deny destructive shell in ask
      if (this.mode === "auto-edit") return { allowed: true };
      return { allowed: false, reason: `Tool "${toolName}" requires interactive approval in ask mode.` };
    }

    const req: ApprovalRequest = {
      toolName,
      category,
      args,
      summary: summarizeToolCall(toolName, args),
    };
    const approved = await this.approvalHandler(req);
    return approved
      ? { allowed: true }
      : { allowed: false, reason: `User denied execution of "${toolName}".` };
  }
}

export function summarizeToolCall(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "bash" && typeof args.command === "string") {
    return `bash: ${args.command}`;
  }
  if ((toolName === "write_file" || toolName === "edit_file" || toolName === "multi_edit") && typeof args.path === "string") {
    return `${toolName}: ${args.path}`;
  }
  const preview = JSON.stringify(args);
  return `${toolName}(${preview.length > 120 ? preview.slice(0, 120) + "..." : preview})`;
}
