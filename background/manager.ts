/**
 * Background task manager: agent shell commands that keep running while the
 * agent works. Each task is one detached process group with a bounded output
 * buffer and a per-task read cursor ("new output since the last read").
 *
 * Nothing is written to disk. Tasks live only in this process: the owner
 * stops them on session shutdown, and a process `exit` hook SIGKILLs any
 * group that is still running.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

export type TaskState = "running" | "exited" | "failed" | "stopped";
export type StopReason = "agent" | "user" | "timeout" | "shutdown";

export interface ShellLaunch {
	shell: string;
	args: string[];
	commandTransport?: "argv" | "stdin";
}

export interface BackgroundTask {
	id: string;
	command: string;
	cwd: string;
	pid?: number;
	startedAt: number;
	endedAt?: number;
	state: TaskState;
	exitCode: number | null;
	signal: string | null;
	stoppedBy?: StopReason;
	error?: string;
}

export interface OutputRead {
	text: string;
	/** Characters that left the buffer before this read could return them. */
	droppedChars: number;
}

export interface ManagerOptions {
	resolveShell: () => ShellLaunch;
	env?: () => NodeJS.ProcessEnv;
	onFinish?: (task: BackgroundTask) => void;
	onChange?: () => void;
	maxRunning?: number;
	maxKeptFinished?: number;
	maxBufferChars?: number;
	/** SIGTERM → SIGKILL delay for stop(). */
	killGraceMs?: number;
	/** Wait for stdio to drain after the shell exits (detached grandchildren can hold pipes). */
	exitDrainMs?: number;
	now?: () => number;
}

export const DEFAULT_MAX_RUNNING = 10;
export const DEFAULT_MAX_KEPT_FINISHED = 30;
export const DEFAULT_MAX_BUFFER_CHARS = 512 * 1024;

interface TaskRecord {
	task: BackgroundTask;
	child?: ChildProcess;
	buffer: string;
	/** Absolute offset of buffer[0] in everything the task ever printed. */
	base: number;
	cursor: number;
	timeout?: NodeJS.Timeout;
	killTimer?: NodeJS.Timeout;
	done: Promise<void>;
	resolveDone: () => void;
	finalized: boolean;
}

// CSI/OSC escape sequences; background output is read as plain text by the model.
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Strips ANSI codes and collapses carriage-return progress redraws to their last frame. */
export function cleanOutput(text: string): string {
	return text
		.replace(ANSI_PATTERN, "")
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => {
			if (!line.includes("\r")) return line;
			const frames = line.split("\r").filter((frame) => frame.length > 0);
			return frames.at(-1) ?? "";
		})
		.join("\n")
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

/** Keeps the last lines/characters of text; reports how many lines were cut. */
export function tailText(text: string, maxLines: number, maxChars: number): { text: string; cutLines: number } {
	let lines = text.split("\n");
	if (lines.at(-1) === "") lines = lines.slice(0, -1);
	const total = lines.length;
	if (lines.length > maxLines) lines = lines.slice(-maxLines);
	let out = lines.join("\n");
	if (out.length > maxChars) {
		out = out.slice(out.length - maxChars);
		const newline = out.indexOf("\n");
		if (newline >= 0 && newline < out.length - 1) out = out.slice(newline + 1);
	}
	const kept = out === "" ? 0 : out.split("\n").length;
	return { text: out, cutLines: total - kept };
}

export class BackgroundManager {
	private readonly records = new Map<string, TaskRecord>();
	private seq = 0;
	private exitHook: (() => void) | undefined;
	private readonly opts: Required<Omit<ManagerOptions, "onFinish" | "onChange" | "env">> &
		Pick<ManagerOptions, "onFinish" | "onChange" | "env">;

	constructor(options: ManagerOptions) {
		this.opts = {
			maxRunning: DEFAULT_MAX_RUNNING,
			maxKeptFinished: DEFAULT_MAX_KEPT_FINISHED,
			maxBufferChars: DEFAULT_MAX_BUFFER_CHARS,
			killGraceMs: 2000,
			exitDrainMs: 300,
			now: Date.now,
			...options,
		};
	}

	list(): BackgroundTask[] {
		return [...this.records.values()].map((record) => ({ ...record.task }));
	}

	get(id: string): BackgroundTask | undefined {
		const record = this.records.get(id);
		return record ? { ...record.task } : undefined;
	}

	runningCount(): number {
		let count = 0;
		for (const record of this.records.values()) if (record.task.state === "running") count++;
		return count;
	}

	start(command: string, cwd: string, options: { timeoutSeconds?: number } = {}): BackgroundTask {
		if (!command.trim()) throw new Error("The command is empty.");
		if (this.runningCount() >= this.opts.maxRunning) {
			throw new Error(
				`${this.opts.maxRunning} background tasks are already running. Stop one before you start another.`,
			);
		}
		const timeoutSeconds = options.timeoutSeconds;
		if (timeoutSeconds !== undefined && (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)) {
			throw new Error("Invalid timeout: use a positive number of seconds.");
		}

		const id = `bg-${++this.seq}`;
		let resolveDone!: () => void;
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve;
		});
		const record: TaskRecord = {
			task: {
				id,
				command,
				cwd,
				startedAt: this.opts.now(),
				state: "running",
				exitCode: null,
				signal: null,
			},
			buffer: "",
			base: 0,
			cursor: 0,
			done,
			resolveDone,
			finalized: false,
		};
		this.records.set(id, record);
		this.prune();

		const shell = this.opts.resolveShell();
		const viaStdin = shell.commandTransport === "stdin";
		let child: ChildProcess;
		try {
			child = spawn(shell.shell, viaStdin ? shell.args : [...shell.args, command], {
				cwd,
				detached: process.platform !== "win32",
				env: this.opts.env?.() ?? process.env,
				stdio: [viaStdin ? "pipe" : "ignore", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (error) {
			this.fail(record, error);
			return { ...record.task };
		}
		record.child = child;
		record.task.pid = child.pid;
		if (viaStdin) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(command);
		}

		for (const stream of [child.stdout, child.stderr]) {
			if (!stream) continue;
			const decoder = new StringDecoder("utf8");
			stream.on("data", (chunk: Buffer) => this.append(record, decoder.write(chunk)));
			stream.on("end", () => this.append(record, decoder.end()));
			stream.on("error", () => {});
		}

		child.on("error", (error) => this.fail(record, error));
		child.on("exit", (code, signal) => {
			record.task.exitCode = code;
			record.task.signal = signal;
			// 'close' waits for every pipe holder; detached grandchildren may keep one open forever.
			const drain = setTimeout(() => this.finalize(record), this.opts.exitDrainMs);
			drain.unref();
			child.once("close", () => {
				clearTimeout(drain);
				this.finalize(record);
			});
		});

		// Background work must never keep a headless pi process alive.
		child.unref();
		(child.stdout as { unref?: () => void } | null)?.unref?.();
		(child.stderr as { unref?: () => void } | null)?.unref?.();

		if (timeoutSeconds !== undefined) {
			record.timeout = setTimeout(() => void this.stop(id, "timeout"), timeoutSeconds * 1000);
			record.timeout.unref();
		}
		this.installExitHook();
		this.opts.onChange?.();
		return { ...record.task };
	}

	/** Returns output the caller has not read yet and advances the cursor. */
	readNew(id: string): OutputRead {
		const record = this.require(id);
		const start = Math.max(record.cursor, record.base);
		const droppedChars = start - record.cursor;
		const text = record.buffer.slice(start - record.base);
		record.cursor = record.base + record.buffer.length;
		return { text: cleanOutput(text), droppedChars };
	}

	/** Returns everything still buffered without moving the cursor. */
	readAll(id: string): OutputRead {
		const record = this.require(id);
		return { text: cleanOutput(record.buffer), droppedChars: record.base };
	}

	async stop(id: string, reason: StopReason): Promise<BackgroundTask> {
		const record = this.require(id);
		if (record.task.state !== "running") return { ...record.task };
		record.task.stoppedBy ??= reason;
		const pid = record.child?.pid;
		if (pid === undefined) {
			this.finalize(record);
			return { ...record.task };
		}
		signalGroup(pid, "SIGTERM");
		record.killTimer = setTimeout(() => {
			if (!record.finalized) signalGroup(pid, "SIGKILL");
		}, this.opts.killGraceMs);
		record.killTimer.unref();
		await record.done;
		return { ...record.task };
	}

	async stopAll(reason: StopReason): Promise<void> {
		const running = [...this.records.values()].filter((record) => record.task.state === "running");
		await Promise.all(running.map((record) => this.stop(record.task.id, reason)));
	}

	/** Synchronous last-resort kill (process exit, shutdown without awaiting). */
	killAllSync(): void {
		for (const record of this.records.values()) {
			if (record.task.state !== "running") continue;
			record.task.stoppedBy ??= "shutdown";
			const pid = record.child?.pid;
			if (pid !== undefined) signalGroup(pid, "SIGKILL");
		}
	}

	dispose(): void {
		this.killAllSync();
		if (this.exitHook) {
			process.removeListener("exit", this.exitHook);
			this.exitHook = undefined;
		}
		for (const record of this.records.values()) {
			if (record.timeout) clearTimeout(record.timeout);
		}
	}

	private require(id: string): TaskRecord {
		const record = this.records.get(id);
		if (!record) {
			const known = [...this.records.keys()];
			throw new Error(
				`No background task "${id}".${known.length ? ` Known tasks: ${known.join(", ")}.` : " No tasks exist."}`,
			);
		}
		return record;
	}

	private append(record: TaskRecord, text: string): void {
		if (!text) return;
		record.buffer += text;
		const overflow = record.buffer.length - this.opts.maxBufferChars;
		if (overflow > 0) {
			record.buffer = record.buffer.slice(overflow);
			record.base += overflow;
		}
	}

	private fail(record: TaskRecord, error: unknown): void {
		if (record.finalized) return;
		record.task.error = error instanceof Error ? error.message : String(error);
		this.finalize(record, "failed");
	}

	private finalize(record: TaskRecord, forced?: TaskState): void {
		if (record.finalized) return;
		record.finalized = true;
		if (record.timeout) clearTimeout(record.timeout);
		if (record.killTimer) clearTimeout(record.killTimer);
		const task = record.task;
		task.endedAt = this.opts.now();
		task.state = forced ?? (task.stoppedBy ? "stopped" : "exited");
		record.child?.stdout?.destroy();
		record.child?.stderr?.destroy();
		record.resolveDone();
		this.prune();
		this.opts.onChange?.();
		this.opts.onFinish?.({ ...task });
	}

	private prune(): void {
		const finished = [...this.records.values()].filter((record) => record.task.state !== "running");
		const excess = finished.length - this.opts.maxKeptFinished;
		for (const record of finished.slice(0, Math.max(0, excess))) this.records.delete(record.task.id);
	}

	private installExitHook(): void {
		if (this.exitHook) return;
		this.exitHook = () => this.killAllSync();
		process.on("exit", this.exitHook);
	}
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			process.kill(pid, signal);
		} catch {
			// Already gone.
		}
	}
}
