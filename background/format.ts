/** Text shapes shared by the background tool, its exit messages, and /bg. */

import { type BackgroundTask, type OutputRead, tailText } from "./manager.js";

/** Model-facing output limits for one tool result. */
export const OUTPUT_MAX_LINES = 400;
export const OUTPUT_MAX_CHARS = 30_000;
/** Exit messages wake the agent, so they carry only a short tail. */
export const EXIT_TAIL_LINES = 40;
export const EXIT_TAIL_CHARS = 4_000;

export function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function elapsed(task: BackgroundTask, now: number): string {
	return formatDuration((task.endedAt ?? now) - task.startedAt);
}

/** One-line state: "running 12s", "exited 0 after 3s", "stopped by user after 1m 2s". */
export function describeState(task: BackgroundTask, now = Date.now()): string {
	const time = elapsed(task, now);
	switch (task.state) {
		case "running":
			return `running ${time}`;
		case "failed":
			return `failed to start${task.error ? `: ${task.error}` : ""}`;
		case "stopped": {
			const by = task.stoppedBy === "timeout" ? "timeout" : `the ${task.stoppedBy ?? "agent"}`;
			return `stopped by ${by} after ${time}`;
		}
		default: {
			const code = task.exitCode ?? (task.signal ? `signal ${task.signal}` : "?");
			return `exited ${code} after ${time}`;
		}
	}
}

export function taskSummary(task: BackgroundTask, now = Date.now()): string {
	const pid = task.state === "running" && task.pid ? ` · pid ${task.pid}` : "";
	return `${task.id} · ${describeState(task, now)}${pid} · ${task.command}`;
}

export function isFailure(task: BackgroundTask): boolean {
	if (task.state === "failed") return true;
	return task.state === "exited" && task.exitCode !== 0;
}

/** Output body with markers for dropped or cut text. */
export function formatOutput(read: OutputRead, maxLines: number, maxChars: number, emptyText: string): string {
	const { text, cutLines } = tailText(read.text, maxLines, maxChars);
	const lines: string[] = [];
	if (read.droppedChars > 0) {
		lines.push(`[${read.droppedChars} earlier characters left the buffer]`);
	}
	if (cutLines > 0) lines.push(`[${cutLines} earlier lines omitted]`);
	lines.push(text.trim() ? text : emptyText);
	return lines.join("\n");
}

export function formatExitMessage(task: BackgroundTask, read: OutputRead, now = Date.now()): string {
	return [
		`Background task ${task.id} ${describeState(task, now)}.`,
		`Command: ${task.command}`,
		"Output tail:",
		formatOutput(read, EXIT_TAIL_LINES, EXIT_TAIL_CHARS, "(no new output)"),
		`Use background action=output id=${task.id} all=true for the full buffered output.`,
	].join("\n");
}

export function formatList(tasks: BackgroundTask[], now = Date.now()): string {
	if (tasks.length === 0) return "No background tasks.";
	const running = tasks.filter((task) => task.state === "running");
	const finished = tasks.filter((task) => task.state !== "running");
	return [...running, ...finished].map((task) => taskSummary(task, now)).join("\n");
}

/** Status pill text, e.g. "2 bg". */
export function statusLabel(running: number): string | undefined {
	return running > 0 ? `${running} bg` : undefined;
}
