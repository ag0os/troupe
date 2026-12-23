import type { Access, AgentSpec } from "../types";
import {
	ArgvBuilder,
	assertInvocation,
	isRecord,
	isStdio,
	nativeArgv,
	parseJsonLine,
	promptModeFor,
} from "./shared";
import type {
	BackendAdapter,
	CommandPlan,
	Emission,
	Invocation,
	ResolvedMcpServer,
	ResolvedValue,
	ResourceNeeds,
	ResourcePaths,
	StreamDecoder,
} from "./types";

/** D-014: coarse access levels as Antigravity mode and sandbox flags. */
const ACCESS_FLAGS: Record<Access, string[]> = {
	"read-only": ["--mode", "plan", "--sandbox"],
	"workspace-write": ["--mode", "accept-edits", "--sandbox"],
	full: ["--dangerously-skip-permissions"],
};

/**
 * The tools of a plain `agy` 1.6.1 session that an agent file can name, plus
 * `generate_image`. An agent file without `tools:` gets a small set with no
 * shell, write, or edit tool, and `agy` has no wildcard. It refuses to start on
 * a name it does not know, so recheck this list against each `agy` release
 * (docs/spikes/antigravity-backend.md).
 */
const DEFAULT_TOOLS = [
	"ask_question",
	"define_subagent",
	"edit_file",
	"generate_image",
	"invoke_subagent",
	"manage_subagents",
	"manage_task",
	"read_file",
	"run_command",
	"run_workflow",
	"schedule",
	"search_web",
	"send_message",
	"update_steps",
	"write_file",
];

const REPLACE_UNSUPPORTED =
	'promptMode "replace" is not supported on antigravity (agy has no prompt-only replace flag and excludeDefaultComponents strips default tools); use promptMode: { antigravity: append }';

/** Deterministic custom agent name inside the ephemeral `.agents/agents/` overlay. */
export function antigravityAgentName(id: string): string {
	return `troupe-${id.replace(/:/g, "-")}`;
}

export const antigravityAdapter: BackendAdapter = {
	id: "antigravity",

	resources(inv: Invocation): ResourceNeeds {
		if (promptModeFor(inv.spec, "antigravity") === "replace") {
			throw new Error(`${inv.spec.id}: ${REPLACE_UNSUPPORTED}`);
		}
		const overlayFiles: Record<string, string> = {};
		if (inv.systemPrompt.length > 0) {
			const name = antigravityAgentName(inv.spec.id);
			overlayFiles[`.agents/agents/${name}.md`] = agentMarkdown(
				inv.spec,
				name,
				inv.systemPrompt,
			);
		}
		const mcpJson = mcpConfigJson(inv.mcp);
		if (mcpJson !== undefined) {
			overlayFiles[".agents/mcp_config.json"] = mcpJson;
		}
		return Object.keys(overlayFiles).length > 0 ? { overlayFiles } : {};
	},

	build(inv: Invocation, paths: ResourcePaths): CommandPlan {
		assertInvocation(inv, "antigravity");
		const { spec } = inv;
		if (promptModeFor(spec, "antigravity") === "replace") {
			throw new Error(`${spec.id}: ${REPLACE_UNSUPPORTED}`);
		}
		const extra = inv.extraAllowRules;
		if (
			extra &&
			(extra.rules.length > 0 || (extra.additionalDirectories ?? []).length > 0)
		) {
			throw new Error(
				`${spec.id}: allow rules are Claude-only and are not emulated on antigravity`,
			);
		}

		const out = new ArgvBuilder();
		const needsOverlay =
			inv.systemPrompt.length > 0 || Object.keys(inv.mcp).length > 0;
		if (needsOverlay) {
			if (!paths.overlayDir) {
				throw new Error(
					"the antigravity adapter needs an overlayDir resource path",
				);
			}
			out.push("--add-dir", paths.overlayDir);
		}
		if (inv.systemPrompt.length > 0) {
			out.push("--agent", antigravityAgentName(spec.id));
		}

		const model = inv.model ?? spec.model?.antigravity;
		if (model !== undefined) out.push("--model", model);
		const effort = inv.effort ?? spec.effort?.antigravity;
		if (effort !== undefined) out.push("--effort", effort);
		if (spec.access !== undefined) out.push(...ACCESS_FLAGS[spec.access]);

		const settings = spec.native?.antigravity?.settings;
		if (settings && Object.keys(settings).length > 0) {
			out.push("--settings", JSON.stringify(settings));
		}

		out.push(...nativeArgv(spec.native?.antigravity?.args));
		out.push(...inv.passthrough);

		if (inv.mode === "stream") {
			out.push("--output-format", "stream-json");
			out.push(`--print=${inv.initialPrompt}`);
		} else if (inv.mode === "print") {
			out.push(`--print=${inv.initialPrompt}`);
		} else if (inv.initialPrompt.length > 0) {
			out.push(`--prompt-interactive=${inv.initialPrompt}`);
		}

		const interactive = inv.mode === "interactive";
		return {
			executable: "agy",
			argv: out.argv,
			displayArgv: out.displayArgv,
			cwd: inv.cwd,
			stdin: interactive ? "inherit" : "ignore",
			stdout: interactive ? "inherit" : "pipe",
			stderr: inv.mode === "print" ? "pipe" : "inherit",
			env: {},
		};
	},

	decoder(): StreamDecoder {
		let wroteText = false;
		let endedWithNewline = true;
		return {
			line(text) {
				if (text.trim().length === 0) return [];
				const event = parseJsonLine(text, "antigravity");
				const delta = responseDeltaOf(event);
				if (delta !== undefined) {
					wroteText = true;
					endedWithNewline = delta.endsWith("\n");
					return [{ stream: "stdout", text: delta }];
				}
				return [{ stream: "stderr", text: `${JSON.stringify(event)}\n` }];
			},
			end(): Emission[] {
				if (wroteText && !endedWithNewline) {
					endedWithNewline = true;
					return [{ stream: "stdout", text: "\n" }];
				}
				return [];
			},
		};
	},
};

function agentMarkdown(
	spec: Readonly<AgentSpec>,
	name: string,
	systemPrompt: string,
): string {
	return [
		"---",
		`name: ${JSON.stringify(name)}`,
		`description: ${JSON.stringify(spec.description)}`,
		"mainAgent: true",
		"subagent: false",
		`tools: [${DEFAULT_TOOLS.join(", ")}]`,
		"---",
		systemPrompt,
		"",
	].join("\n");
}

/**
 * `.agents/mcp_config.json` written with mode 0600 inside the ephemeral
 * overlay directory. Antigravity 1.6.1 does not expand `${VAR}` in MCP headers,
 * so resolved HTTP headers live inside this owner-only file rather than argv.
 */
function mcpConfigJson(
	servers: Record<string, ResolvedMcpServer>,
): string | undefined {
	if (Object.keys(servers).length === 0) return undefined;
	return JSON.stringify({
		mcpServers: Object.fromEntries(
			Object.entries(servers).map(([name, server]) => [
				name,
				serverJson(server),
			]),
		),
	});
}

function serverJson(server: ResolvedMcpServer): Record<string, unknown> {
	if (isStdio(server)) {
		const json: Record<string, unknown> = {
			command: server.command.actual,
		};
		if (server.args) json.args = server.args.map((arg) => arg.actual);
		if (server.env) json.env = mapValues(server.env, (v) => v.actual);
		if (server.cwd) json.cwd = server.cwd.actual;
		return json;
	}
	const json: Record<string, unknown> = { url: server.url.actual };
	if (server.headers) {
		json.headers = mapValues(server.headers, (value) => value.actual);
	}
	return json;
}

function mapValues<T extends ResolvedValue, U>(
	record: Record<string, T>,
	map: (value: T) => U,
): Record<string, U> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [key, map(value)]),
	);
}

/** Incremental text delta of an `agent_response` step update, if present. */
function responseDeltaOf(event: unknown): string | undefined {
	if (!isRecord(event) || event.event !== "step_update") return undefined;
	const update = event.step_update;
	if (
		!isRecord(update) ||
		update.step_type !== "agent_response" ||
		typeof update.text_delta !== "string" ||
		update.text_delta.length === 0
	) {
		return undefined;
	}
	return update.text_delta;
}
