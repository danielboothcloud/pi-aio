import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pigHarnessBinary } from "../recipes/pig-host.js";
import { relaunchEntryArgs } from "../recipes/trampoline.js";

export interface HostCommand {
	command: string;
	/** Runtime flags and CLI script that precede the agent's own arguments. */
	args: string[];
}

export interface HostProcess {
	env: Record<string, string | undefined>;
	argv: string[];
	execPath: string;
	execArgv: string[];
}

/** Used when the running host cannot be started again. */
const FALLBACK_COMMAND = "pi";

/** True when the script belongs to a Pi CLI package; forks keep `piConfig`. */
function isPiCliScript(script: string): boolean {
	for (let dir = dirname(script); ; dir = dirname(dir)) {
		const manifest = join(dir, "package.json");
		if (existsSync(manifest)) {
			const parsed = JSON.parse(readFileSync(manifest, "utf8"));
			// Build output can hold a bare `{"type":"module"}` manifest.
			if (parsed.name) return parsed.piConfig !== undefined;
		}
		if (dir === dirname(dir)) return false;
	}
}

/** The CLI script the host's Node/Bun runtime was started with, if it is Pi's. */
function piCliScript(entry: string): string | undefined {
	try {
		const script = realpathSync(entry);
		if (!isPiCliScript(script)) return undefined;
		// rpc-entry forces RPC mode; children need the normal CLI beside it.
		const cli = join(
			dirname(script),
			basename(script).replace(/^rpc-entry(?=\.)/, "cli"),
		);
		return existsSync(cli) ? cli : undefined;
	} catch {
		return undefined;
	}
}

/**
 * How to start a child on the agent that runs this extension: Pi, PiG,
 * Pi-Bolt, or another Pi build. `AIO_SUBAGENT_PI_BINARY` always wins.
 */
export function resolveHostCommand(host: HostProcess = process): HostCommand {
	const explicit = host.env.AIO_SUBAGENT_PI_BINARY?.trim();
	if (explicit) return { command: explicit, args: [] };
	const pig = pigHarnessBinary(host.env);
	if (pig) return { command: pig, args: [] };

	const fallback = { command: FALLBACK_COMMAND, args: [] };
	// An update can remove the running version from disk.
	if (!host.argv[1] || !existsSync(host.execPath)) return fallback;
	const [entry] = relaunchEntryArgs(host.argv);
	if (!entry) return { command: host.execPath, args: [] };
	// An SDK app that embeds Pi is not a Pi CLI and must not be started again.
	const script = piCliScript(entry);
	if (!script) return fallback;
	// Keep loaders (a source checkout needs them), but not the debugger port.
	const runtimeArgs = host.execArgv.filter((arg) => !arg.startsWith("--inspect"));
	return { command: host.execPath, args: [...runtimeArgs, script] };
}
