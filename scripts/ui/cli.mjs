#!/usr/bin/env node
// CLI for isolated UI instances.
//
//   node scripts/ui/cli.mjs dev   [--profile empty|demo] [--port N] [--sample-modes] [--plugin DIR]... [--open MODE]... [--json]
//   node scripts/ui/cli.mjs start [same flags]                      # detached; prints PORT, URL, SCRATCH (or one JSON line with --json)
//   node scripts/ui/cli.mjs restart SCRATCH [--plugin DIR]... [--json]   # stop the server, keep the scratch, reinstall bundles, boot again
//   node scripts/ui/cli.mjs stop SCRATCH [--force]                  # stops that instance only and deletes its scratch; refused (2) while another process is booting/restarting it, unless --force
//
// Exit codes: 0 ok, 1 boot failure, 2 usage (also: stop refused while booting/restarting), 3 invalid plugin bundle, 4 plugin activation error, 5 plugin readiness timeout.

import fs from "node:fs";
import path from "node:path";
import { PROFILES } from "./profiles.mjs";
import { attachExistingWorkspaces, describePlugins, waitPluginsActive } from "./local-plugins.mjs";
import { ROOT, assertOwnedScratch, assertStoppable, isPidAlive, lockPath, logTail, readLock, resolveScratch, restartInstance, startInstance, stopInstance, stopServerOf } from "./instance.mjs";

const USAGE = [
	"usage: cli.mjs dev|start [--profile empty|demo] [--port N] [--sample-modes] [--plugin DIR]... [--open MODE]... [--json]",
	"       cli.mjs restart SCRATCH [--plugin DIR]... [--json]",
	"       cli.mjs stop SCRATCH [--force]",
].join("\n");

function fail(message, code = 1) {
	console.error(`error: ${message}`);
	process.exit(code);
}

/** @param {string[]} args */
function parseStartOptions(args, { restart = false } = {}) {
	const options = { profile: "empty", port: undefined, sampleModes: false, plugins: [], open: [], json: false };
	const value = (i) => (args[i] === undefined || args[i].startsWith("--") ? fail(`${args[i - 1]} needs a value\n${USAGE}`, 2) : args[i]);
	for (let i = 0; i < args.length; i++) {
		const flag = args[i];
		if (flag === "--plugin") options.plugins.push(value(++i));
		else if (flag === "--json") options.json = true;
		else if (restart) fail(`unknown flag ${flag}\n${USAGE}`, 2);
		else if (flag === "--open") options.open.push(value(++i));
		else if (flag === "--sample-modes") options.sampleModes = true;
		else if (flag === "--port") options.port = Number(args[++i]);
		else if (flag === "--profile") options.profile = args[++i];
		else fail(`unknown flag ${flag}\n${USAGE}`, 2);
	}
	if (!PROFILES.includes(options.profile)) fail(`unknown profile "${options.profile}" (${PROFILES.join("|")})`, 2);
	if (options.open.length && !options.plugins.length) fail("--open needs at least one --plugin", 2);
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

function bootFailure(error, trap) {
	if (trap.signal.aborted) fail(`interrupted during startup; ${error?.cleanupFailed ? "cleanup failed" : "cleaned up"}`, trap.code);
	fail(error.message, error.exitCode ?? 1);
}

/** Failure report that survives scratch cleanup: stderr plus artifacts/ui/launcher/<ts>/. */
function writeFailureReport(instance, error, { kept }) {
	const dir = path.join(ROOT, "artifacts", "ui", "launcher", new Date().toISOString().replace(/[:.]/g, "-"));
	const report = { exitCode: error.exitCode ?? 1, error: error.message, url: instance.url, scratch: instance.scratch, scratchKept: kept, plugins: instance.plugins, serverLogTail: logTail(path.join(instance.scratch, "server.log"), 60) };
	try {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
		fs.copyFileSync(path.join(instance.scratch, "server.log"), path.join(dir, "server.log"));
		console.error(`failure report: ${dir}`);
	} catch {
		/* best effort */
	}
	console.error(JSON.stringify(report));
}

/**
 * Wait for the requested plugins, create the requested workspaces. Returns the JSON-able plugin list.
 * On failure or signal: `cleanup` (stop + delete for start/dev, stop only for restart), then exit with the failure class code
 * (the signal code when interrupted).
 */
async function prepareInstance(instance, options, trap, { cleanup, kept, existing = false }) {
	try {
		trap.signal.throwIfAborted();
		if (!instance.plugins.length) return [];
		await waitPluginsActive(instance.url, instance.plugins, { signal: trap.signal });
		const described = await describePlugins(instance.url, instance.plugins, options.open, trap.signal);
		if (existing) await attachExistingWorkspaces(instance.url, described, trap.signal);
		return described;
	} catch (error) {
		const interrupted = trap.signal.aborted;
		if (!interrupted) writeFailureReport(instance, error, { kept });
		try {
			await cleanup();
		} catch (cleanupError) {
			console.error(`cleanup failed: ${cleanupError.message}`);
		}
		if (interrupted) return fail("interrupted while waiting for plugins; instance stopped", trap.code);
		return fail(error.message, error.exitCode ?? 4);
	}
}

const fullCleanup = (instance) => () => stopInstance(instance.scratch);

function printReady(instance, plugins, json) {
	if (json) console.log(JSON.stringify({ url: instance.url, port: instance.port, scratch: instance.scratch, pid: instance.pid, plugins }));
}

/** Foreground: run until SIGINT/SIGTERM, then stop the whole owned tree. */
async function dev(args) {
	const options = parseStartOptions(args);
	const trap = trapSignals();
	const instance = await startInstance({ ...options, signal: trap.signal }).catch((error) => bootFailure(error, trap));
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
	const plugins = await prepareInstance(instance, options, trap, {
		kept: false,
		cleanup: async () => {
			stopping = true;
			clearInterval(watch);
			await stopInstance(instance.scratch);
		},
	});
	trap.onSignal = shutdown;
	if (options.json) printReady(instance, plugins, true);
	else console.log(`UI ready: ${instance.url}`);
}

function printHuman(instance, plugins) {
	console.log(`PORT=${instance.port}\nURL=${instance.url}\nSCRATCH=${instance.scratch}`);
	for (const p of plugins) for (const w of p.workspaces) console.log(`WORKSPACE=${p.id}/${w.modeId} ${w.url}`);
}

async function start(args) {
	const options = parseStartOptions(args);
	const trap = trapSignals();
	const instance = await startInstance({ ...options, signal: trap.signal }).catch((error) => bootFailure(error, trap));
	const plugins = await prepareInstance(instance, options, trap, { kept: false, cleanup: fullCleanup(instance) });
	if (options.json) printReady(instance, plugins, true);
	else printHuman(instance, plugins);
}

async function restart(args) {
	const [scratchArg, ...rest] = args;
	if (!scratchArg || scratchArg.startsWith("--")) fail(USAGE, 2);
	const options = parseStartOptions(rest, { restart: true });
	const trap = trapSignals();
	const instance = await restartInstance(scratchArg, { plugins: options.plugins, signal: trap.signal }).catch((error) => bootFailure(error, trap));
	const plugins = await prepareInstance(instance, { open: [] }, trap, {
		kept: true,
		existing: true,
		cleanup: () => stopServerOf(instance.scratch),
	});
	if (options.json) printReady(instance, plugins, true);
	else printHuman(instance, plugins);
}

async function stop(args) {
	const force = args.includes("--force");
	const [target, ...extra] = args.filter((a) => a !== "--force");
	if (!target || extra.length) fail(USAGE, 2);
	const scratch = resolveScratch(target);
	const lock = readLock(lockPath());
	assertOwnedScratch(scratch, lock);
	assertStoppable(lock, scratch, { force });
	await stopInstance(scratch);
	console.log(`stopped; removed ${scratch}`);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { dev, start, restart, stop };
if (!(command in commands)) fail(USAGE, 2);
commands[command](rest).catch((error) => fail(error.message, error.exitCode ?? 1));
