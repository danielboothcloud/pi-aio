import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { findVcs } from "../git-commit/vcs.ts";

// NOTE: Pi writes its own title after these events with no hook to follow, so repaint a few times.
const REPAINT_DELAYS_MS = [0, 250, 1000, 3000];

export function projectName(cwd: string, home = homedir()): string {
	if (cwd === home) return "~";
	const root = findVcs(cwd)?.root;
	const folder = basename(cwd) || cwd;
	if (root === cwd) return folder;
	const parent = root ?? dirname(cwd);
	const parentName = parent === home ? "" : basename(parent);
	return parentName ? `${parentName}/${folder}` : folder;
}

export function terminalTitle(project: string, session: string | undefined): string {
	return session ? `${project} · ${session}` : project;
}

/** Put the project first in the terminal title, so truncated tabs stay identifiable. */
export function registerTerminalTitle(pi: ExtensionAPI, options: { delaysMs?: number[] } = {}): void {
	// NOTE: Orca reads agent state from its own title format.
	if (process.env.AIO_SUBAGENT_CHILD === "1" || process.env.ORCA_PANE_KEY) return;

	let timers: ReturnType<typeof setTimeout>[] = [];

	function cancelRepaints(): void {
		timers.forEach(clearTimeout);
		timers = [];
	}

	function schedulePaint(ctx: ExtensionContext): void {
		if (ctx.mode !== "tui") return;
		cancelRepaints();
		const project = projectName(ctx.cwd);
		const paint = () => {
			try {
				ctx.ui.setTitle(terminalTitle(project, pi.getSessionName()));
			} catch {
				// A replaced session invalidates its context; the new session paints its own title.
				cancelRepaints();
			}
		};
		timers = (options.delaysMs ?? REPAINT_DELAYS_MS).map((delay) => {
			const timer = setTimeout(paint, delay);
			timer.unref?.();
			return timer;
		});
	}

	pi.on("session_start", (_event, ctx) => schedulePaint(ctx));
	pi.on("session_info_changed", (_event, ctx) => schedulePaint(ctx));
	pi.on("agent_start", (_event, ctx) => schedulePaint(ctx));
	pi.on("session_shutdown", cancelRepaints);
}
