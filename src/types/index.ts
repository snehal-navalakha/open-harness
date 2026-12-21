export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  thinking?: string;
  timestamp: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimatedCostUsd: number;
}

export interface StreamChunk {
  type: "text" | "thinking" | "tool_call" | "usage" | "done";
  text?: string;
  thinking?: string;
  toolCall?: ToolCall;
  usage?: Partial<TokenUsage>;
  stopReason?: string;
}

export interface JSONSchema {
  type: string;
  description?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: string[];
  default?: unknown;
  additionalProperties?: boolean | JSONSchema;
}

export type ToolCategory = "read" | "write" | "shell" | "git" | "web" | "mcp" | "agent" | "meta";

export interface ToolDefinition {
  name: string;
  description: string;
  category: ToolCategory;
  parameters: JSONSchema;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolExecutionResult>;
}

export interface ToolExecutionResult {
  output: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
}

export type PermissionMode = "ask" | "auto-edit" | "plan" | "yolo";

export type SandboxMode = "local" | "docker";

export interface ApprovalRequest {
  toolName: string;
  category: ToolCategory;
  args: Record<string, unknown>;
  summary: string;
}

export type ApprovalHandler = (req: ApprovalRequest) => Promise<boolean>;

export interface TaskItem {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed" | "blocked";
  notes?: string;
  updatedAt: number;
}

export interface CheckpointEntry {
  id: string;
  label: string;
  timestamp: number;
  files: Record<string, string | null>; // relativePath -> original content (null if file did not exist)
}

export interface MCPServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface HarnessConfig {
  provider: "anthropic" | "openai" | "gemini" | "openrouter" | "ollama" | "mock" | "auto";
  model: string;
  apiKey?: string;
  baseUrl?: string;
  permissionMode: PermissionMode;
  sandboxMode: SandboxMode;
  dockerImage: string;
  maxIterations: number;
  maxContextTokens: number;
  compactionThreshold: number;
  temperature: number;
  maxOutputTokens: number;
  allowCommands: string[];
  denyCommands: string[];
  mcpServers: Record<string, MCPServerConfig>;
  customInstructions?: string;
}

export interface SessionMetadata {
  id: string;
  title: string;
  workspace: string;
  provider: string;
  model: string;
  permissionMode: PermissionMode;
  sandboxMode: SandboxMode;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  usage: TokenUsage;
}

export interface SessionState {
  metadata: SessionMetadata;
  messages: ChatMessage[];
  tasks: TaskItem[];
  checkpoints: CheckpointEntry[];
}

export type AgentEvent =
  | { type: "turn_start"; turn: number }
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_start"; toolCall: ToolCall }
  | { type: "tool_end"; toolCall: ToolCall; result: ToolExecutionResult; durationMs: number }
  | { type: "approval_required"; request: ApprovalRequest }
  | { type: "compaction"; beforeMessages: number; afterMessages: number; summary: string }
  | { type: "tasks_updated"; tasks: TaskItem[] }
  | { type: "checkpoint_created"; checkpoint: CheckpointEntry }
  | { type: "usage_updated"; usage: TokenUsage }
  | { type: "subagent_start"; id: string; prompt: string }
  | { type: "subagent_end"; id: string; summary: string }
  | { type: "error"; message: string }
  | { type: "turn_end"; response: string; usage: TokenUsage };

export type EventListener = (event: AgentEvent) => void;

export interface ToolContext {
  workspace: string;
  sessionId: string;
  signal?: AbortSignal;
  emit: EventListener;
  recordFileBeforeWrite: (filePath: string) => Promise<void>;
  getTasks: () => TaskItem[];
  setTasks: (tasks: TaskItem[]) => void;
  spawnSubagent: (prompt: string, maxTurns?: number) => Promise<string>;
  executeShell: (command: string, opts?: { cwd?: string; timeoutMs?: number; background?: boolean }) => Promise<{ stdout: string; stderr: string; exitCode: number; backgroundId?: string }>;
  executeArgs: (bin: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  getBackgroundOutput: (id: string) => { output: string; running: boolean; exitCode: number | null };
  killBackground: (id: string) => boolean;
}
