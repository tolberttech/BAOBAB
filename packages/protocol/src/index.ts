/** Types shared by the server and the web client. This file has no runtime code. */

export interface WorkspaceInfo { id: string; name: string; path: string; lastOpened: number }
export interface FileEntry { name: string; path: string; type: 'file' | 'dir'; ignored?: boolean }
export interface FileContent { path: string; content: string; hash: string; binary: false }
export interface UnreadableFile { path: string; binary: true; reason: 'binary' | 'too-large'; size: number }

export interface SearchOptions { query: string; regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; include?: string }
export interface SearchMatch { path: string; line: number; column: number; length: number; preview: string }
export interface SearchResult { matches: SearchMatch[]; files: number; truncated: boolean }

export type GitState = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?' | 'T';
export interface GitChange { path: string; from?: string; state: GitState }
export interface GitStatus {
  repo: boolean; branch?: string; upstream?: string; ahead: number; behind: number; hasCommits: boolean;
  remotes: string[]; staged: GitChange[]; unstaged: GitChange[]; conflicts: GitChange[];
}
export interface GitCommit { hash: string; author: string; date: number; subject: string }
export interface GithubRepo { fullName: string; url: string; private: boolean; description: string }

export interface TaskDef { id: string; label: string; command: string; kind: 'test' | 'build' | 'run' | 'lint' }
export interface TaskRun { runId: string; taskId: string; label: string; command: string; status: 'running' | 'passed' | 'failed' | 'stopped'; exitCode: number | null; output: string }

/** `server` is the language server that is ready to use; `install` says how to get one. Both null: colours only. */
export interface LanguageSupport { server: string | null; install: string | null; startByHand: boolean }

export type ProviderKind = 'openai' | 'anthropic';
/** 'native': the API takes tool definitions. 'text': tools are described in the prompt and read from the reply. */
export type ToolStyle = 'native' | 'text';
export interface ProviderPreset {
  id: string; label: string; kind: ProviderKind; baseUrl: string; toolStyle: ToolStyle; needsKey: boolean;
  defaultModel?: string; keyUrl?: string; note?: string;
}
export interface ProviderConfig {
  id: string; preset: string; label: string; kind: ProviderKind; baseUrl: string; model: string; toolStyle: ToolStyle;
  maxOutputTokens: number; contextChars: number; priceInput: number | null; priceOutput: number | null; hasKey: boolean;
}

export interface AiSettings { activeProvider: string | null; dailyTokenLimit: number | null; maxSteps: number }
export interface UsageRow { day: string; provider: string; model: string; requests: number; inputTokens: number; outputTokens: number; costUsd: number | null; estimated: boolean }
export interface UsageSummary { rows: UsageRow[]; todayTokens: number; dailyTokenLimit: number | null }

export interface ToolCall { id: string; name: string; input: Record<string, unknown> }
export interface ToolResult { id: string; name: string; content: string; isError?: boolean }
export type ChatMessage =
  | { role: 'user'; content: string; display?: string; attachments?: string[] }
  /** `raw` is the provider's own wire form, replayed byte for byte to that provider kind only. */
  | { role: 'assistant'; content: string; toolCalls: ToolCall[]; raw?: { kind: ProviderKind; content: unknown } }
  | { role: 'tool'; results: ToolResult[] };

export type AgentMode = 'ask' | 'agent';
export type SpecialistRole = 'architect' | 'developer' | 'debugger' | 'tester' | 'security' | 'documentation';
export interface PlanStep { title: string; status: 'pending' | 'in_progress' | 'done' | 'failed' }
export interface Attachment { path: string; startLine?: number; endLine?: number; problems?: string[] }
export interface Conversation { id: string; workspaceId: string; title: string; updated: number }

export interface ApprovalRequest {
  id: string; tool: string; title: string; reason: string; danger: boolean;
  /** For commands: in the sandbox, in it with the internet, or outside it. */
  access?: 'sandbox' | 'network' | 'computer';
  command?: string; path?: string; before?: string; after?: string;
  /** Offered only for commands that are not flagged as dangerous. */
  canRemember: boolean;
}
export interface SandboxStatus {
  on: boolean; kind: 'bubblewrap' | 'seatbelt' | null;
  /** Why it is not on: no sandbox for this system, not installed, refused by the system, or switched off. */
  problem: 'unsupported' | 'missing' | 'blocked' | 'off' | null; detail?: string;
}
export interface FileChange { runId: string; path: string; kind: 'created' | 'modified' | 'deleted'; undone: boolean }
export type RunStatus = 'done' | 'stopped' | 'error' | 'step-limit' | 'token-limit';

export type AgentEvent =
  | { type: 'run-start'; runId: string }
  | { type: 'text'; text: string; agent?: SpecialistRole }
  | { type: 'message'; message: ChatMessage; agent?: SpecialistRole }
  | { type: 'tool-start'; call: ToolCall; agent?: SpecialistRole }
  | { type: 'tool-end'; result: ToolResult; agent?: SpecialistRole }
  | { type: 'approval'; request: ApprovalRequest; agent?: SpecialistRole }
  | { type: 'approval-resolved'; id: string; approved: boolean }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'changes'; changes: FileChange[] }
  | { type: 'usage'; inputTokens: number; outputTokens: number; costUsd: number | null }
  | { type: 'notice'; text: string }
  | { type: 'run-end'; runId: string; status: RunStatus; error?: string };

export interface AuditEntry { id: number; time: number; actor: string; action: string; target: string; outcome: string }

export type ServerMessage =
  | { type: 'ready' }
  | { type: 'fs'; workspaceId: string; paths: string[] }
  /** `end` counts everything the terminal ever printed, so text that is also in a fetched buffer is not shown twice. */
  | { type: 'terminal-data'; id: string; data: string; end: number }
  | { type: 'terminal-exit'; id: string; code: number }
  | { type: 'task'; workspaceId: string; run: Omit<TaskRun, 'output'>; chunk?: string }
  | { type: 'agent'; conversationId: string; event: AgentEvent };

export type ClientMessage =
  | { type: 'auth'; token: string }
  | { type: 'watch'; workspaceId: string | null }
  | { type: 'terminal-input'; id: string; data: string }
  | { type: 'terminal-resize'; id: string; cols: number; rows: number };
