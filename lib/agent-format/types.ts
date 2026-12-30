export const BACKENDS = ["claude", "codex", "antigravity"] as const;
export type Backend = (typeof BACKENDS)[number];

export const PROMPT_MODES = ["append", "replace"] as const;
export type PromptMode = (typeof PROMPT_MODES)[number];
/** One mode for every backend, or a mode per backend; a missing backend appends. */
export type PromptModeDeclaration =
	| PromptMode
	| Partial<Record<Backend, PromptMode>>;

export const AGENT_MODES = ["interactive", "print", "stream"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const ACCESS_LEVELS = ["read-only", "workspace-write", "full"] as const;
export type Access = (typeof ACCESS_LEVELS)[number];

/** Framework flags every binary owns; declarations may not reuse them. */
export const FRAMEWORK_OPTIONS = {
	backend: { takesValue: true },
	cwd: { takesValue: true },
	model: { takesValue: true },
	print: { takesValue: false },
	"show-prompt": { takesValue: false },
	help: { takesValue: false },
} as const;
export type FrameworkOption = keyof typeof FRAMEWORK_OPTIONS;

/** Short framework flags; declarations may not reuse these letters. */
export const FRAMEWORK_SHORTS = { h: "help" } as const satisfies Record<
	string,
	FrameworkOption
>;

export type NativeArg = string | { flag: string };

export type FlagSpec =
	| { type: "boolean"; description: string; short?: string; default?: boolean }
	| { type: "string"; description: string; short?: string; default?: string }
	| {
			type: "enum";
			description: string;
			short?: string;
			values: string[];
			default?: string;
	  };

export type StdioMcpServer = {
	command: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
};
export type HttpMcpServer = { url: string; headers?: Record<string, string> };
export type McpServer = StdioMcpServer | HttpMcpServer;

export interface Effort {
	claude?: "low" | "medium" | "high" | "max";
	codex?: "minimal" | "low" | "medium" | "high";
	antigravity?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
}

export interface NativeDeclarations {
	claude?: { args?: NativeArg[]; settings?: Record<string, unknown> };
	codex?: { args?: NativeArg[]; config?: Record<string, unknown> };
	antigravity?: { args?: NativeArg[]; settings?: Record<string, unknown> };
}

/** The frontmatter of an `agents/<ns>/<name>.md` declaration. */
export interface AgentSource {
	description: string;
	backends: [Backend, ...Backend[]];
	promptMode?: PromptModeDeclaration;
	mode?: AgentMode;
	initialPrompt?: string;
	includes?: string[];
	flags?: Record<string, FlagSpec>;
	model?: Partial<Record<Backend, string>>;
	effort?: Effort;
	access?: Access;
	mcp?: Record<string, McpServer>;
	native?: NativeDeclarations;
	/**
	 * `false` makes tokens after a standalone `--` positional arguments, so
	 * nothing reaches the backend CLI (D-039). Defaults to `true`.
	 */
	passthrough?: boolean;
}

/** The compiled, backend-neutral spec embedded in each binary. */
export interface AgentSpec {
	id: string;
	description: string;
	backends: [Backend, ...Backend[]];
	promptMode: PromptModeDeclaration;
	mode: AgentMode;
	initialPrompt: string;
	systemPrompt: string;
	flags: Record<string, FlagSpec>;
	model?: Partial<Record<Backend, string>>;
	effort?: Effort;
	access?: Access;
	mcp?: Record<string, McpServer>;
	native?: NativeDeclarations;
	/** Present only when declared; absent means `true` (D-039). */
	passthrough?: boolean;
}

/** Whether tokens after `--` go to the backend CLI (D-039). */
export function forwardsPassthrough(spec: Readonly<AgentSpec>): boolean {
	return spec.passthrough !== false;
}

export interface CommandRequest {
	argv: [string, ...string[]];
	cwd?: string;
	env?: Record<string, string>;
}

export interface CommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface PrepareContext {
	readonly flags: Readonly<Record<string, string | boolean>>;
	readonly args: readonly string[];
	/** Verbatim backend tail after the user's standalone `--`; always set by the runner. */
	readonly passthrough: readonly string[];
	readonly cwd: string;
	readonly backend: Backend;
	/** Whether `model` came from `--model`; always set by the runner. */
	readonly modelFromFlag: boolean;
	/** Framework flag or declaration model, before prepare overrides. */
	readonly model?: string;
	/** Effective mode after `--print`, not `spec.mode`. */
	readonly mode: AgentMode;
	/** True under `--show-prompt`. */
	readonly preview: boolean;
	readonly spec: Readonly<AgentSpec>;
	readonly signal: AbortSignal;
	readonly runCommand: (request: CommandRequest) => Promise<CommandResult>;
}

/** One entry of a hook event: an optional matcher and the handlers it runs. */
export interface ClaudeHookGroup {
	matcher?: string;
	/** Handlers as Claude Code documents them; fields are passed unchanged, `undefined` ones left out. */
	hooks: { type: string; [field: string]: unknown }[];
}

/**
 * The Claude settings `prepare` may compute for one launch. The list is
 * closed so that Troupe's permission rules have one prepared path,
 * `extraAllowRules`; a hook is still a program that runs as the user.
 */
export interface ClaudeSettings {
	/** Lifecycle hooks by event name, except those that can approve a tool call. */
	hooks?: Record<string, ClaudeHookGroup[]>;
	autoCompactWindow?: number;
	precomputeCompactionEnabled?: boolean;
	idleCompaction?: boolean;
}

export type PrepareResult =
	| {
			systemPromptFragments?: string[];
			initialPrompt?: string;
			extraAllowRules?: { rules: string[]; additionalDirectories?: string[] };
			/** Claude only; each key replaces the same declared setting. */
			claudeSettings?: ClaudeSettings;
			sessionName?: string;
			model?: string;
			effort?: string;
			codexHome?: string;
			cwd?: string;
			/** Variables added to the backend's environment, on any backend. */
			env?: Record<string, string>;
			flagOverrides?: Record<string, string | boolean>;
			beforeRunMessages?: string[];
			afterRunMessages?: string[];
	  }
	| { exit: { message: string; code: number; stream: "stdout" | "stderr" } };

export interface RunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	failure?: {
		stage: "prepare" | "interpolation" | "adapter" | "spawn" | "backend";
		message: string;
	};
}

export interface FinishResult {
	exitCode: number;
	stdout?: string;
	stderr?: string;
}

export type Prepare = (
	ctx: PrepareContext,
) => PrepareResult | Promise<PrepareResult>;

export type Finish = (
	result: RunResult,
	ctx: PrepareContext,
) => FinishResult | Promise<FinishResult>;

/** What `dispatch` sees: the caller's directory and environment. */
export interface DispatchContext {
	readonly cwd: string;
	readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * A raw-argv route that runs before the CLI parser (D1). `exec` describes a
 * program the runner spawns with inherited stdio: an absolute `file`, its
 * `args` unchanged, an absolute `cwd`, and variables `env` adds to the
 * caller's environment. Extensions describe the program, never spawn it
 * (D-015).
 */
export type DispatchResult =
	| {
			exec: {
				file: string;
				args: string[];
				cwd: string;
				env: Record<string, string>;
			};
	  }
	| { exit: { message: string; code: number; stream: "stdout" | "stderr" } };

/** Returns undefined to leave the argv to the CLI parser. */
export type Dispatch = (
	argv: readonly string[],
	ctx: DispatchContext,
) => DispatchResult | undefined | Promise<DispatchResult | undefined>;

/** Names a sibling extension may export for the generated entry to import. */
export const EXTENSION_EXPORTS = ["prepare", "finish", "dispatch"] as const;
export type ExtensionExport = (typeof EXTENSION_EXPORTS)[number];
