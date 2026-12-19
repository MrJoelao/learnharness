#!/usr/bin/env node
// CLI for isolated UI instances.
//
//   (--profile NAME is an alias of --scenario NAME)
//   node scripts/ui/cli.mjs dev   [--scenario NAME] [--test-provider-script FILE] [--port N] [--sample-modes] [--plugin DIR]... [--open MODE]... [--json]
//   node scripts/ui/cli.mjs start [same flags]                      # detached; prints PORT, URL, SCRATCH (or one JSON line with --json)
//   node scripts/ui/cli.mjs restart SCRATCH [--plugin DIR]... [--json]   # stop the server, keep the scratch, reinstall bundles, boot again
//   node scripts/ui/cli.mjs stop SCRATCH [--force]                  # stops that instance only and deletes its scratch; refused (2) while another process is booting/restarting it, unless --force
//
// Exit codes: 0 ok, 1 boot failure, 2 usage (also: stop refused while booting/restarting), 3 invalid plugin bundle, 4 plugin activation error, 5 plugin readiness timeout.

import path from "node:path";
import { DEFAULT_SCENARIO, scenarioNames } from "./scenario-registry.mjs";
import { attachExistingWorkspaces, describePlugins, waitPluginsActive } from "./local-plugins.mjs";
import { ROOT, assertOwnedScratch, assertStoppable, foregroundVerdict, isPidAlive, lockPath, logTail, readLock, resolveScratch, restartInstance, setupScenario, startInstance, stopInstance, stopServerOf, writeFailureReport } from "./instance.mjs";

const USAGE = [
	"usage: cli.mjs dev|start [--scenario NAME] [--test-provider-script FILE] [--port N] [--sample-modes] [--plugin DIR]... [--open MODE]... [--json]",
	"       cli.mjs restart SCRATCH [--plugin DIR]... [--json]",
	"       cli.mjs stop SCRATCH [--force]",
].join("\n");

function fail(message, code = 1) {
	console.error(`error: ${message}`);
	process.exit(code);
}

/** @param {string[]} args */
function parseStartOptions(args, { restart = false } = {}) {
	const options = { scenario: DEFAULT_SCENARIO, testProviderScript: undefined, port: undefined, sampleModes: false, plugins: [], open: [], json: false };
	const value = (i) => (args[i] === undefined || args[i].startsWith("--") ? fail(`${args[i - 1]} needs a value\n${USAGE}`, 2) : args[i]);
	for (let i = 0; i < args.length; i++) {
		const flag = args[i];
		if (flag === "--plugin") options.plugins.push(value(++i));
		else if (flag === "--json") options.json = true;
		else if (restart) fail(`unknown flag ${flag}\n${USAGE}`, 2);
		else if (flag === "--open") options.open.push(value(++i));
		else if (flag === "--sample-modes") options.sampleModes = true;
		else if (flag === "--port") options.port = Number(args[++i]);
		else if (flag === "--scenario" || flag === "--profile") options.scenario = value(++i);
		else if (flag === "--test-provider-script") options.testProviderScript = path.resolve(value(++i));
		else fail(`unknown flag ${flag}\n${USAGE}`, 2);
	}
	if (!scenarioNames().includes(options.scenario)) fail(`unknown scenario "${options.scenario}" (${scenarioNames().join("|")})`, 2);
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

/** Keep the evidence of a failed boot (startInstance deletes the scratch right after) and name its directory in the error. */
function onBootFailure(scratch, error) {
	const dir = path.join(ROOT, "artifacts", "ui", "launcher", new Date().toISOString().replace(/[:.]/g, "-"));
	writeFailureReport({ scratch }, error, { kept: false, dir });
	error.message += `\nfailure report: ${dir}`;
}

function bootFailure(error, trap) {
	if (trap.signal.aborted) fail(`interrupted during startup; ${error?.cleanupFailed ? "cleanup failed" : "cleaned up"}`, trap.code);
	fail(error.message, error.exitCode ?? 1);
}

/**
 * Wait for the requested plugins, create the requested workspaces. Returns the JSON-able plugin list.
 * On failure or signal: `cleanup` (stop + delete for start/dev, stop only for restart), then exit with the failure class code
 * (the signal code when interrupted).
 */
async function prepareInstance(instance, options, trap, { cleanup, kept, existing = false }) {
	try {
		trap.signal.throwIfAborted();
		let described = [];
		if (instance.plugins.length) {
			await waitPluginsActive(instance.url, instance.plugins, { signal: trap.signal });
			described = await describePlugins(instance.url, instance.plugins, options.open, trap.signal);
			if (existing) await attachExistingWorkspaces(instance.url, described, trap.signal);
		}
		if (!existing) await setupScenario(instance.scratch, instance.url);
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
	if (json) console.log(JSON.stringify({ url: instance.url, port: instance.port, scratch: instance.scratch, pid: instance.pid, plugins, scenario: instance.scenario }));
}

/** Foreground: run until SIGINT/SIGTERM, then stop the whole owned tree. */
async function dev(args) {
	const options = parseStartOptions(args);
	const trap = trapSignals();
	const instance = await startInstance({ scenario: options.scenario, testProviderScript: options.testProviderScript, port: options.port, sampleModes: options.sampleModes, plugins: options.plugins, signal: trap.signal, onBootFailure }).catch((error) => bootFailure(error, trap));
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
	// Segue il lock, non il pid iniziale: `restart` sostituisce il server e il lock sempre nomina quello corrente.
	const lock = lockPath();
	const watch = setInterval(() => {
		try {
			const verdict = foregroundVerdict(readLock(lock), instance.scratch);
			if (verdict === "kept") {
				stopping = true;
				clearInterval(watch);
				console.error(`error: the dev server is down after a failed restart; the scratch is kept: ${instance.scratch}\nFix the problem and run \`restart ${instance.scratch}\`, or \`stop ${instance.scratch}\` to delete it.`);
				process.exit(1);
			}
			if (verdict !== "gone") return;
			console.error(`error: dev server exited; tail of log:\n${logTail(`${instance.scratch}/server.log`)}`);
		} catch (error) {
			console.error(`error: instance monitor failed: ${error.message}`);
		}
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
	console.log(`PORT=${instance.port}\nURL=${instance.url}\nSCRATCH=${instance.scratch}\nSCENARIO=${instance.scenario}`);
	for (const p of plugins) for (const w of p.workspaces) console.log(`WORKSPACE=${p.id}/${w.modeId} ${w.url}`);
}

async function start(args) {
	const options = parseStartOptions(args);
	const trap = trapSignals();
	const instance = await startInstance({ scenario: options.scenario, testProviderScript: options.testProviderScript, port: options.port, sampleModes: options.sampleModes, plugins: options.plugins, signal: trap.signal, onBootFailure }).catch((error) => bootFailure(error, trap));
	const plugins = await prepareInstance(instance, options, trap, { kept: false, cleanup: fullCleanup(instance) });
	if (options.json) printReady(instance, plugins, true);
	else printHuman(instance, plugins);
}

async function restart(args) {
	const [scratchArg, ...rest] = args;
	if (!scratchArg || scratchArg.startsWith("--")) fail(USAGE, 2);
	const options = parseStartOptions(rest, { restart: true });
	const trap = trapSignals();
	const instance = await restartInstance(scratchArg, { plugins: options.plugins, signal: trap.signal, onBootFailure }).catch((error) => bootFailure(error, trap));
	const plugins = await prepareInstance(instance, { open: [] }, trap, {
		kept: true,
		existing: true,
		cleanup: () => stopServerOf(instance.scratch),
	});
	instance.commit();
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
