/**
 * background — agent shell commands that keep running while the agent works.
 *
 * - Tool `background` (start | output | list | stop). `start` is a shell
 *   execution surface: blocklist and permission-modes gate it like bash
 *   (see permission-modes/utils.ts shellCommandOf). rtk/hypa rewrites key on
 *   `bash` only, so background output stays raw and streams live.
 * - Exit: a steer message with the output tail that wakes an idle agent.
 *   Agent stops report in the tool result instead; user stops (/bg) inform
 *   the agent at its next turn without waking it.
 * - Status: a running-count pill (frame metadata when a frame owns the
 *   surface, else a footer status) and the user-only `/bg` command.
 * - Lifecycle: tasks belong to this process; session shutdown stops them.
 *   Subagent children register nothing (a headless child must not leave
 *   processes behind after it settles).
 */

import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getShellConfig } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { probeFrameEditor, requestFrameRepaint, setFrameMetadataContributor } from "../frame/protocol.js";
import { BACKGROUND_SHELL_TOOL } from "../permission-modes/utils.js";
import { chromeHeader, fitLine } from "../ui/chrome.js";
import {
	describeState,
	formatExitMessage,
	formatList,
	formatOutput,
	isFailure,
	OUTPUT_MAX_CHARS,
	OUTPUT_MAX_LINES,
	statusLabel,
	taskSummary,
} from "./format.js";
import { type BackgroundTask, BackgroundManager, type ManagerOptions } from "./manager.js";

export const BACKGROUND_TOOL = BACKGROUND_SHELL_TOOL;
export const BACKGROUND_EXIT_MESSAGE = "aio-background-exit";
export const BACKGROUND_OUTPUT_ENTRY = "aio-background-output";
export const BACKGROUND_STATUS_KEY = "aio-background";
export const BACKGROUND_FRAME_KEY = "background";

/** A start waits this long so instant failures (typo, missing binary) return in the tool result. */
export const START_SETTLE_MS = 500;
export const MAX_WAIT_SECONDS = 600;
const ICON = "⚙";

export interface BackgroundOptions {
	/** Test seam: manager options (shell, limits, timers). */
	manager?: Partial<ManagerOptions>;
	startSettleMs?: number;
}

interface ExitMessageDetails {
	task: BackgroundTask;
}

interface OutputEntryData {
	task: BackgroundTask;
	text: string;
}

const actionSchema = StringEnum(["start", "output", "list", "stop"] as const);

const parameters = Type.Object({
	action: actionSchema,
	command: Type.Optional(Type.String({ description: "Shell command to run (action=start)" })),
	id: Type.Optional(Type.String({ description: "Task id such as bg-1 (action=output or stop)" })),
	timeout: Type.Optional(
		Type.Number({ description: "action=start: stop the task after this many seconds (default: no limit)" }),
	),
	wait: Type.Optional(
		Type.Number({
			description: `action=output: wait up to this many seconds for the task to exit first (max ${MAX_WAIT_SECONDS})`,
		}),
	),
	all: Type.Optional(
		Type.Boolean({ description: "action=output: return all buffered output, not only output since the last read" }),
	),
});

type Params = {
	action: "start" | "output" | "list" | "stop";
	command?: string;
	id?: string;
	timeout?: number;
	wait?: number;
	all?: boolean;
};

function toolResult(text: string, details: Record<string, unknown> = {}) {
	return { content: [{ type: "text" as const, text }], details };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		signal?.addEventListener("abort", done, { once: true });
	});
}

export function registerBackground(pi: ExtensionAPI, options: BackgroundOptions = {}): void {
	if (process.env.AIO_SUBAGENT_CHILD === "1") return;

	const startSettleMs = options.startSettleMs ?? START_SETTLE_MS;
	let lastCtx: ExtensionContext | undefined;
	let shuttingDown = false;
	/** Starts still inside their settle window report their own exit. */
	const settling = new Set<string>();
	/** Exits waited on by action=output are reported there, not by message. */
	const awaited = new Set<string>();
	const exitWaiters = new Map<string, Array<() => void>>();

	const manager = new BackgroundManager({
		resolveShell: () => getShellConfig(),
		onChange: () => syncStatus(),
		onFinish: (task) => handleFinish(task),
		...options.manager,
	});

	function handleFinish(task: BackgroundTask): void {
		for (const wake of exitWaiters.get(task.id) ?? []) wake();
		exitWaiters.delete(task.id);
		if (shuttingDown || settling.has(task.id) || awaited.has(task.id)) return;
		if (task.stoppedBy === "agent" || task.stoppedBy === "shutdown") return;
		const read = manager.readNew(task.id);
		pi.sendMessage<ExitMessageDetails>(
			{
				customType: BACKGROUND_EXIT_MESSAGE,
				content: formatExitMessage(task, read),
				display: true,
				details: { task },
			},
			// A user stop is already known to the user; it should not start a new run.
			{ deliverAs: "steer", triggerTurn: task.stoppedBy !== "user" },
		);
	}

	function waitForExit(id: string, ms: number, signal?: AbortSignal): Promise<void> {
		if (manager.get(id)?.state !== "running") return Promise.resolve();
		return new Promise((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", wake);
				resolve();
			};
			const timer = setTimeout(wake, ms);
			signal?.addEventListener("abort", wake, { once: true });
			exitWaiters.set(id, [...(exitWaiters.get(id) ?? []), wake]);
		});
	}

	function syncStatus(ctx: ExtensionContext | undefined = lastCtx): void {
		if (shuttingDown) return;
		const label = statusLabel(manager.runningCount());
		if (probeFrameEditor(pi).supported) {
			setFrameMetadataContributor(
				BACKGROUND_FRAME_KEY,
				label ? () => ({ background: { icon: ICON, label, role: "accent" } }) : undefined,
			);
			requestFrameRepaint();
			if (ctx?.hasUI) ctx.ui.setStatus(BACKGROUND_STATUS_KEY, undefined);
			return;
		}
		setFrameMetadataContributor(BACKGROUND_FRAME_KEY, undefined);
		if (ctx?.hasUI) ctx.ui.setStatus(BACKGROUND_STATUS_KEY, label ? `${ICON} ${label}` : undefined);
	}

	function requireId(params: Params): string {
		const id = params.id?.trim();
		if (!id) throw new Error(`action=${params.action} needs an id. Use action=list to see task ids.`);
		return id;
	}

	async function startTask(params: Params, ctx: ExtensionContext, signal?: AbortSignal) {
		const command = params.command ?? "";
		const task = manager.start(command, ctx.cwd, { timeoutSeconds: params.timeout });
		settling.add(task.id);
		try {
			await Promise.race([waitForExit(task.id, startSettleMs, signal), sleep(startSettleMs, signal)]);
		} finally {
			settling.delete(task.id);
		}
		const current = manager.get(task.id) ?? task;
		if (current.state === "running") {
			const early = manager.readNew(task.id);
			const lines = [
				`Started ${current.id}${current.pid ? ` (pid ${current.pid})` : ""} in ${current.cwd}: ${command}`,
				"You get a message when it exits. Keep working; use action=output to check on it.",
			];
			if (early.text.trim()) {
				lines.push("Output so far:", formatOutput(early, OUTPUT_MAX_LINES, OUTPUT_MAX_CHARS, ""));
			}
			return toolResult(lines.join("\n"), { task: current });
		}
		// It already ended: report it here, like a foreground command.
		const read = manager.readNew(task.id);
		const text = [
			`${current.id} ${describeState(current)}: ${command}`,
			formatOutput(read, OUTPUT_MAX_LINES, OUTPUT_MAX_CHARS, "(no output)"),
		].join("\n");
		if (isFailure(current)) throw new Error(text);
		return toolResult(text, { task: current });
	}

	async function readOutput(params: Params, signal?: AbortSignal) {
		const id = requireId(params);
		if (!manager.get(id)) throw new Error(`No background task "${id}". Use action=list to see task ids.`);
		const waitSeconds = Math.min(Math.max(params.wait ?? 0, 0), MAX_WAIT_SECONDS);
		if (waitSeconds > 0 && manager.get(id)?.state === "running") {
			awaited.add(id);
			try {
				await waitForExit(id, waitSeconds * 1000, signal);
			} finally {
				awaited.delete(id);
			}
		}
		const task = manager.get(id)!;
		const read = params.all ? manager.readAll(id) : manager.readNew(id);
		const empty = params.all ? "(no output)" : "(no new output)";
		const text = [taskSummary(task), formatOutput(read, OUTPUT_MAX_LINES, OUTPUT_MAX_CHARS, empty)].join("\n");
		return toolResult(text, { task });
	}

	async function stopTask(params: Params) {
		const id = requireId(params);
		const task = await manager.stop(id, "agent");
		const read = manager.readNew(id);
		const text = [taskSummary(task), formatOutput(read, OUTPUT_MAX_LINES, OUTPUT_MAX_CHARS, "(no new output)")].join(
			"\n",
		);
		return toolResult(text, { task });
	}

	pi.registerTool({
		name: BACKGROUND_TOOL,
		label: "Background",
		description:
			"Run a shell command in the background while you keep working, then read its output or stop it. Use it for dev servers, watchers, and slow builds or test runs. Actions: start (command, optional timeout seconds), output (id; returns output since the last read; wait=N waits up to N seconds for exit; all=true returns the full buffer), list, stop (id). When a task exits on its own you get a message with its exit code and output tail. Tasks stop when the session ends.",
		promptSnippet: "Run long shell commands (dev servers, watchers, slow builds/tests) in the background while you keep working",
		promptGuidelines: [
			"Use background action=start for commands that run for a long time or never exit (dev servers, watchers); use bash for short commands.",
			"After background action=start, continue with other work. Do not poll in a loop: you get a message when the task exits; use action=output with wait only when you have nothing else to do.",
			"Stop background tasks you no longer need with background action=stop.",
		],
		parameters,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			lastCtx = ctx;
			const input = params as Params;
			switch (input.action) {
				case "start":
					return startTask(input, ctx, signal);
				case "output":
					return readOutput(input, signal);
				case "stop":
					return stopTask(input);
				case "list":
					return toolResult(formatList(manager.list()), { tasks: manager.list() });
				default:
					throw new Error(`Unknown action "${String((input as { action?: unknown }).action)}".`);
			}
		},
	});

	pi.registerMessageRenderer<ExitMessageDetails>(BACKGROUND_EXIT_MESSAGE, (message, options, theme) => {
		const task = (message.details as ExitMessageDetails | undefined)?.task;
		if (!task) return undefined;
		const body = typeof message.content === "string" ? message.content : "";
		return {
			invalidate() {},
			render(width: number): string[] {
				const tone = isFailure(task) ? "error" : task.state === "stopped" ? "warning" : "success";
				const rows = [
					chromeHeader(theme, { title: "Background", meta: `${task.id} ${describeState(task)}`, icon: ICON, tone }, width),
					fitLine(`  ${theme.fg("muted", task.command)}`, width),
				];
				if (options.expanded) {
					for (const line of wrapTextWithAnsi(body, Math.max(1, width - 2))) {
						rows.push(fitLine(`  ${theme.fg("dim", line)}`, width));
					}
				}
				return rows;
			},
		};
	});

	pi.registerEntryRenderer<OutputEntryData>(BACKGROUND_OUTPUT_ENTRY, (entry, _options, theme) => {
		const data = entry.data;
		if (!data?.task) return undefined;
		return {
			invalidate() {},
			render(width: number): string[] {
				const rows = [
					chromeHeader(
						theme,
						{ title: "Background output", meta: `${data.task.id} ${describeState(data.task)}`, icon: ICON },
						width,
					),
					fitLine(`  ${theme.fg("muted", data.task.command)}`, width),
				];
				for (const line of wrapTextWithAnsi(data.text, Math.max(1, width - 2))) {
					rows.push(fitLine(`  ${line}`, width));
				}
				return rows;
			},
		};
	});

	function showOutput(id: string): void {
		const task = manager.get(id);
		if (!task) throw new Error(`No background task "${id}".`);
		// The user view never moves the agent's read cursor.
		const text = formatOutput(manager.readAll(id), 200, 20_000, "(no output)");
		pi.appendEntry<OutputEntryData>(BACKGROUND_OUTPUT_ENTRY, { task, text });
	}

	async function userStop(id: string, ctx: ExtensionContext): Promise<void> {
		const task = await manager.stop(id, "user");
		ctx.ui.notify(`Background ${task.id} ${describeState(task)}.`, "info");
	}

	async function pickTask(ctx: ExtensionContext): Promise<void> {
		const tasks = manager.list().sort((a, b) => Number(b.state === "running") - Number(a.state === "running"));
		if (tasks.length === 0) {
			ctx.ui.notify("No background tasks.", "info");
			return;
		}
		const labels = tasks.map((task) => taskSummary(task));
		const picked = await ctx.ui.select("Background tasks", labels);
		const task = tasks[labels.indexOf(picked ?? "")];
		if (!task) return;
		const actions = task.state === "running" ? ["Show output", "Stop task"] : ["Show output"];
		const action = await ctx.ui.select(`${task.id}: ${task.command}`, actions);
		if (action === "Show output") showOutput(task.id);
		else if (action === "Stop task") await userStop(task.id, ctx);
	}

	pi.registerCommand("bg", {
		description: "List, inspect, or stop the agent's background tasks: /bg [list | output <id> | stop <id|all>]",
		getArgumentCompletions: (prefix: string) => {
			const [sub = "", rest] = prefix.split(/\s+/, 2);
			if (rest === undefined) {
				return ["list", "output", "stop"]
					.filter((name) => name.startsWith(sub))
					.map((name) => ({ value: `${name} `, label: name }));
			}
			const ids = manager.list().map((task) => task.id);
			if (sub === "stop") ids.push("all");
			return ids.filter((id) => id.startsWith(rest)).map((id) => ({ value: `${sub} ${id}`, label: id }));
		},
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const [sub = "", id = ""] = args.trim().split(/\s+/);
			try {
				if (sub === "output" && id) return showOutput(id);
				if (sub === "stop" && id === "all") {
					await Promise.all(
						manager
							.list()
							.filter((task) => task.state === "running")
							.map((task) => manager.stop(task.id, "user")),
					);
					ctx.ui.notify("Stopped all background tasks.", "info");
					return;
				}
				if (sub === "stop" && id) return await userStop(id, ctx);
				if ((sub === "" || sub === "list") && ctx.hasUI && ctx.mode === "tui") return await pickTask(ctx);
				if (sub === "" || sub === "list") {
					ctx.ui.notify(formatList(manager.list()), "info");
					return;
				}
				ctx.ui.notify("Usage: /bg [list | output <id> | stop <id|all>]", "warning");
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		lastCtx = ctx;
		syncStatus(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		shuttingDown = true;
		setFrameMetadataContributor(BACKGROUND_FRAME_KEY, undefined);
		if (ctx.hasUI) ctx.ui.setStatus(BACKGROUND_STATUS_KEY, undefined);
		// SIGTERM now; the manager's exit hook SIGKILLs anything left if pi exits first.
		void manager.stopAll("shutdown").finally(() => manager.dispose());
	});
}
