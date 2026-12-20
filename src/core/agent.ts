import crypto from "node:crypto";
import path from "node:path";
import { MCPManager } from "../mcp/client.js";
import type { LLMProvider } from "../providers/base.js";
import { createProvider } from "../providers/registry.js";
import { CheckpointManager } from "../sandbox/checkpoints.js";
import { ShellExecutor } from "../sandbox/executor.js";
import { createDefaultToolRegistry, type ToolRegistry } from "../tools/registry.js";
import type {
  AgentEvent,
  ApprovalHandler,
  ChatMessage,
  EventListener,
  HarnessConfig,
  PermissionMode,
  SessionState,
  ToolCall,
  ToolContext,
  ToolExecutionResult,
} from "../types/index.js";
import { compactMessages, shouldCompact, truncateToolOutput } from "./context.js";
import { PermissionGuard, redactSecrets } from "./permissions.js";
import { buildSystemPrompt } from "./prompt.js";
import { SessionStore } from "./session.js";

export interface AgentOptions {
  workspace: string;
  config: HarnessConfig;
  launchConfig?: Pick<HarnessConfig, "provider" | "apiKey" | "baseUrl">;
  provider?: LLMProvider;
  sessionStore?: SessionStore;
  session?: SessionState;
  toolRegistry?: ToolRegistry;
  approvalHandler?: ApprovalHandler;
  checkpoints?: CheckpointManager;
  isSubagent?: boolean;
}

export class CodingAgent {
  readonly workspace: string;
  config: HarnessConfig;
  provider: LLMProvider;
  readonly sessionStore: SessionStore;
  readonly session: SessionState;
  readonly tools: ToolRegistry;
  readonly permissions: PermissionGuard;
  readonly checkpoints: CheckpointManager;
  readonly shell: ShellExecutor;
  readonly mcp: MCPManager;

  private readonly listeners = new Set<EventListener>();
  private readonly isSubagent: boolean;
  private readonly launchConfig: Pick<HarnessConfig, "provider" | "apiKey" | "baseUrl">;
  private running = false;

  constructor(opts: AgentOptions) {
    this.workspace = path.resolve(opts.workspace);
    this.config = { ...opts.config };
    this.launchConfig = opts.launchConfig ?? {
      provider: opts.config.provider,
      apiKey: opts.config.apiKey,
      baseUrl: opts.config.baseUrl,
    };
    this.provider = opts.provider ?? createProvider(this.config);
    this.sessionStore = opts.sessionStore ?? new SessionStore();
    this.session = opts.session ?? this.sessionStore.create(this.workspace, this.config);
    this.isSubagent = Boolean(opts.isSubagent);
    this.tools = opts.toolRegistry ?? createDefaultToolRegistry({ includeSubagent: !this.isSubagent });
    this.permissions = new PermissionGuard(this.config, opts.approvalHandler);
    this.checkpoints = opts.checkpoints ?? new CheckpointManager(this.workspace, this.session.checkpoints);
    this.shell = new ShellExecutor({
      workspace: this.workspace,
      sandboxMode: this.config.sandboxMode,
      dockerImage: this.config.dockerImage,
    });
    this.mcp = new MCPManager();
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // never crash agent loop due to listener error
      }
    }
  }

  async initMCP(): Promise<{ connected: string[]; toolCount: number; errors: string[] }> {
    if (Object.keys(this.config.mcpServers).length === 0) {
      return { connected: [], toolCount: 0, errors: [] };
    }
    const { tools, errors } = await this.mcp.connectAll(this.config.mcpServers);
    this.tools.registerMany(tools);
    return {
      connected: this.mcp.listConnected(),
      toolCount: tools.length,
      errors,
    };
  }

  setPermissionMode(mode: PermissionMode): void {
    this.config.permissionMode = mode;
    this.session.metadata.permissionMode = mode;
    this.permissions.setMode(mode);
    this.persist();
  }

  setModel(model: string, providerName?: HarnessConfig["provider"]): void {
    this.config.model = model;
    if (providerName) {
      this.config.provider = providerName;
      const matchesLaunch = providerName === this.launchConfig.provider;
      this.config.apiKey = matchesLaunch ? this.launchConfig.apiKey : undefined;
      this.config.baseUrl = matchesLaunch ? this.launchConfig.baseUrl : undefined;
      this.provider = createProvider(this.config);
    }
    this.session.metadata.model = this.config.model;
    this.session.metadata.provider = this.config.provider;
    this.persist();
  }

  compactNow(): { before: number; after: number; summary: string } {
    const before = this.session.messages.length;
    const { compacted, summary } = compactMessages(this.session.messages);
    this.session.messages = compacted;
    this.emit({ type: "compaction", beforeMessages: before, afterMessages: compacted.length, summary });
    this.persist();
    return { before, after: compacted.length, summary };
  }

  rewind(checkpointId?: string): { restored: string[]; deleted: string[]; checkpointId: string } {
    const res = this.checkpoints.rewind(checkpointId);
    this.session.checkpoints = this.checkpoints.list();
    this.persist();
    return { restored: res.restored, deleted: res.deleted, checkpointId: res.checkpoint.id };
  }

  isBusy(): boolean {
    return this.running;
  }

  async run(userInput: string, opts: { signal?: AbortSignal; maxTurns?: number } = {}): Promise<string> {
    const trimmed = userInput.trim();
    if (!trimmed) return "";
    if (this.running) {
      throw new Error("A run is already in progress for this session.");
    }
    this.running = true;

    if (this.session.messages.length === 0 && this.session.metadata.title === "New session") {
      this.session.metadata.title = trimmed.slice(0, 64);
    }

    this.session.messages.push({
      id: `msg_${crypto.randomBytes(4).toString("hex")}`,
      role: "user",
      content: trimmed,
      timestamp: Date.now(),
    });

    if (!this.isSubagent) {
      this.checkpoints.beginTurn(trimmed);
    }
    const maxTurns = opts.maxTurns ?? this.config.maxIterations;
    const recentSignatures: string[] = [];
    let finalResponse = "";

    try {
      for (let turn = 1; turn <= maxTurns; turn++) {
        if (opts.signal?.aborted) {
          throw new Error("Run aborted by user.");
        }

        if (shouldCompact(this.session.messages, this.config.maxContextTokens, this.config.compactionThreshold)) {
          this.compactNow();
        }

        this.emit({ type: "turn_start", turn });

        const systemPrompt = buildSystemPrompt({
          workspace: this.workspace,
          config: this.config,
          tasks: this.session.tasks,
          isSubagent: this.isSubagent,
        });

        let assistantText = "";
        let assistantThinking = "";
        const toolCalls: ToolCall[] = [];

        for await (const chunk of this.provider.stream({
          model: this.config.model,
          systemPrompt,
          messages: this.session.messages,
          tools: this.tools.list(),
          temperature: this.config.temperature,
          maxOutputTokens: this.config.maxOutputTokens,
          signal: opts.signal,
        })) {
          if (chunk.type === "text" && chunk.text) {
            assistantText += chunk.text;
            this.emit({ type: "text_delta", text: chunk.text });
          } else if (chunk.type === "thinking" && chunk.thinking) {
            assistantThinking += chunk.thinking;
            this.emit({ type: "thinking_delta", text: chunk.thinking });
          } else if (chunk.type === "tool_call" && chunk.toolCall) {
            toolCalls.push(chunk.toolCall);
          } else if (chunk.type === "usage" && chunk.usage) {
            this.session.metadata.usage.inputTokens += chunk.usage.inputTokens ?? 0;
            this.session.metadata.usage.outputTokens += chunk.usage.outputTokens ?? 0;
            this.session.metadata.usage.cacheReadTokens =
              (this.session.metadata.usage.cacheReadTokens ?? 0) + (chunk.usage.cacheReadTokens ?? 0);
            this.session.metadata.usage.cacheWriteTokens =
              (this.session.metadata.usage.cacheWriteTokens ?? 0) + (chunk.usage.cacheWriteTokens ?? 0);
            this.session.metadata.usage.estimatedCostUsd += chunk.usage.estimatedCostUsd ?? 0;
            this.emit({ type: "usage_updated", usage: { ...this.session.metadata.usage } });
          }
        }

        const assistantMsg: ChatMessage = {
          id: `msg_${crypto.randomBytes(4).toString("hex")}`,
          role: "assistant",
          content: assistantText,
          thinking: assistantThinking || undefined,
          toolCalls: toolCalls.length ? toolCalls : undefined,
          timestamp: Date.now(),
        };
        this.session.messages.push(assistantMsg);
        finalResponse = assistantText;

        if (toolCalls.length === 0) {
          break;
        }

        // Doom-loop guard: detect identical repeated tool calls 3 times in a row
        const signature = JSON.stringify(toolCalls.map((t) => [t.name, t.arguments]));
        recentSignatures.push(signature);
        if (recentSignatures.length >= 3 && recentSignatures.slice(-3).every((s) => s === signature)) {
          const warn = "Stopped repeated identical tool call loop. Please reconsider your approach or ask the user.";
          for (const tc of toolCalls) {
            this.session.messages.push({
              id: `msg_${crypto.randomBytes(4).toString("hex")}`,
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: warn,
              isError: true,
              timestamp: Date.now(),
            });
          }
          continue;
        }

        // Execute read-only batches in parallel; mutating calls sequentially
        const allReadOnly = toolCalls.every((tc) => {
          const def = this.tools.get(tc.name);
          return def && def.category === "read";
        });

        const results = allReadOnly
          ? await Promise.all(toolCalls.map((tc) => this.executeToolCall(tc, opts.signal)))
          : await this.executeSequentially(toolCalls, opts.signal);

        for (let i = 0; i < toolCalls.length; i++) {
          const tc = toolCalls[i];
          const res = results[i];
          this.session.messages.push({
            id: `msg_${crypto.randomBytes(4).toString("hex")}`,
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: truncateToolOutput(redactSecrets(res.output)),
            isError: res.isError,
            timestamp: Date.now(),
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ type: "error", message: msg });
      throw err;
    } finally {
      this.running = false;
      if (!this.isSubagent) {
        const checkpoint = this.checkpoints.commitTurn();
        if (checkpoint) {
          this.session.checkpoints = this.checkpoints.list();
          this.emit({ type: "checkpoint_created", checkpoint });
        }
        this.persist();
      }
    }

    this.emit({ type: "turn_end", response: finalResponse, usage: { ...this.session.metadata.usage } });
    return finalResponse;
  }

  dispose(): void {
    this.shell.dispose();
    this.mcp.closeAll();
  }

  private persist(): void {
    if (!this.isSubagent) {
      this.sessionStore.save(this.session);
    }
  }

  private async executeSequentially(toolCalls: ToolCall[], signal?: AbortSignal): Promise<ToolExecutionResult[]> {
    const out: ToolExecutionResult[] = [];
    for (const tc of toolCalls) {
      out.push(await this.executeToolCall(tc, signal));
    }
    return out;
  }

  private async executeToolCall(tc: ToolCall, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const started = Date.now();
    this.emit({ type: "tool_start", toolCall: tc });

    const def = this.tools.get(tc.name);
    if (!def) {
      const res: ToolExecutionResult = { output: `Unknown tool: ${tc.name}`, isError: true };
      this.emit({ type: "tool_end", toolCall: tc, result: res, durationMs: Date.now() - started });
      return res;
    }

    const decision = await this.permissions.check(def.name, def.category, tc.arguments);
    if (!decision.allowed) {
      const res: ToolExecutionResult = { output: decision.reason || "Permission denied.", isError: true };
      this.emit({ type: "tool_end", toolCall: tc, result: res, durationMs: Date.now() - started });
      return res;
    }

    const ctx: ToolContext = {
      workspace: this.workspace,
      sessionId: this.session.metadata.id,
      signal,
      emit: (e) => this.emit(e),
      recordFileBeforeWrite: (fp) => this.checkpoints.recordBeforeWrite(fp),
      getTasks: () => [...this.session.tasks],
      setTasks: (tasks) => {
        this.session.tasks = tasks;
        this.persist();
      },
      spawnSubagent: (prompt, maxTurns) => this.runSubagent(prompt, maxTurns, signal),
      executeShell: (cmd, opts) => this.shell.execute(cmd, opts),
      executeArgs: (bin, args, opts) => this.shell.executeArgs(bin, args, opts),
      getBackgroundOutput: (id) => this.shell.getBackgroundOutput(id),
      killBackground: (id) => this.shell.killBackground(id),
    };

    let result: ToolExecutionResult;
    try {
      result = await def.execute(tc.arguments, ctx);
    } catch (err) {
      result = { output: `Tool error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
    }

    this.emit({ type: "tool_end", toolCall: tc, result, durationMs: Date.now() - started });
    return result;
  }

  private async runSubagent(prompt: string, maxTurns = 12, signal?: AbortSignal): Promise<string> {
    const subId = `sub_${crypto.randomBytes(3).toString("hex")}`;
    this.emit({ type: "subagent_start", id: subId, prompt });

    const child = new CodingAgent({
      workspace: this.workspace,
      config: { ...this.config, maxIterations: maxTurns },
      provider: this.provider,
      sessionStore: this.sessionStore,
      approvalHandler: this.permissions.getApprovalHandler(),
      checkpoints: this.checkpoints,
      isSubagent: true,
    });

    try {
      const summary = await child.run(prompt, { signal, maxTurns });
      this.emit({ type: "subagent_end", id: subId, summary: summary.slice(0, 400) });
      return summary || "(subagent completed without text output)";
    } finally {
      child.dispose();
    }
  }
}
