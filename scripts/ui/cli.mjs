#!/usr/bin/env node
// CLI for isolated UI instances.
//
//   node scripts/ui/cli.mjs dev   [--profile empty|demo] [--port N] [--sample-modes]  # foreground; Ctrl-C stops
//   node scripts/ui/cli.mjs start [--profile empty|demo] [--port N] [--sample-modes]  # detached; prints PORT, URL, SCRATCH
//   node scripts/ui/cli.mjs stop SCRATCH                                              # stops that instance only

import { PROFILES } from "./profiles.mjs";
import { assertOwnedScratch, isPidAlive, lockPath, logTail, readLock, resolveScratch, startInstance, stopInstance } from "./instance.mjs";

const USAGE = [
	"usage: cli.mjs dev|start [--profile empty|demo] [--port N] [--sample-modes]",
	"       cli.mjs stop SCRATCH",
].join("\n");

function fail(message, code = 1) {
	console.error(`error: ${message}`);
	process.exit(code);
}

/** @param {string[]} args */
function parseStartOptions(args) {
	const options = { profile: "empty", port: undefined, sampleModes: false };
	for (let i = 0; i < args.length; i++) {
		switch (args[i]) {
			case "--sample-modes":
				options.sampleModes = true;
				break;
			case "--port":
				options.port = Number(args[++i]);
				break;
			case "--profile":
				options.profile = args[++i];
				break;
			default:
				fail(`unknown flag ${args[i]}\n${USAGE}`, 2);
		}
	}
	if (!PROFILES.includes(options.profile)) fail(`unknown profile "${options.profile}" (${PROFILES.join("|")})`, 2);
	return options;
}

const SIGNALS = [
	["SIGINT", 130],
	["SIGTERM", 143],
	["SIGHUP", 129],
];

/**
 * Installed before startup: a signal during boot aborts it (startInstance then runs its failed-boot cleanup);
 * once the instance is up, `onSignal` is replaced by the foreground shutdown.
 */
function trapSignals() {
	const ac = new AbortController();
	const trap = {
		signal: ac.signal,
		code: 1,
		/** @type {(code: number) => void} */
		onSignal: (code) => {
			trap.code = code;
			ac.abort();
		},
	};
	for (const [name, code] of SIGNALS) process.on(name, () => trap.onSignal(code));
	return trap;
}

async function boot(args, trap) {
	try {
		return await startInstance({ ...parseStartOptions(args), signal: trap.signal });
	} catch (error) {
		fail(trap.signal.aborted ? `interrupted during startup; ${error?.cleanupFailed ? "cleanup failed" : "cleaned up"}` : error.message, trap.signal.aborted ? trap.code : 1);
	}
}

/** Foreground: run until SIGINT/SIGTERM, then stop the whole owned tree. */
async function dev(args) {
	const trap = trapSignals();
	const instance = await boot(args, trap);
	let stopping = false;
	const shutdown = async (code) => {
		if (stopping) return;
		stopping = true;
		clearInterval(watch);
		try {
			await stopInstance(instance.scratch);
		} catch (error) {
			console.error(`cleanup failed: ${error.message}`);
		}
		process.exit(code);
	};
	trap.onSignal = shutdown;
	// Il server puo' morire da solo: segnala e pulisci invece di restare appesi.
	const watch = setInterval(() => {
		if (isPidAlive(instance.pid)) return;
		console.error(`error: dev server exited; tail of log:\n${logTail(`${instance.scratch}/server.log`)}`);
		shutdown(1);
	}, 2000);
	if (!isPidAlive(instance.pid)) {
		console.error(`error: dev server exited before ready; tail of log:\n${logTail(`${instance.scratch}/server.log`)}`);
		return shutdown(1);
	}
	console.log(`UI ready: ${instance.url}`);
}

async function start(args) {
	const instance = await boot(args, trapSignals());
	console.log(`PORT=${instance.port}\nURL=${instance.url}\nSCRATCH=${instance.scratch}`);
}

async function stop(args) {
	if (args.length !== 1) fail(USAGE, 2);
	const scratch = resolveScratch(args[0]);
	assertOwnedScratch(scratch, readLock(lockPath()));
	await stopInstance(scratch);
	console.log(`stopped; removed ${scratch}`);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { dev, start, stop };
if (!(command in commands)) fail(USAGE, 2);
commands[command](rest).catch((error) => fail(error.message));
