import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { setImmediate } from "node:timers/promises";
import { it, mock } from "node:test";
import puppeteer, { type Browser } from "puppeteer-core";
import { browserServiceIdleMs, realHeadless } from "../src/agent/subagents/headless.ts";

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}

/** Production entry point, with only process/CDP transport mocked. No process,
 * browser, DNS lookup or socket is actually opened by this fixture. */
function lifecycleFixture(opts: { enableNewPage?: boolean; failNewPage?: boolean } = {}) {
	const killed: number[] = [];
	const spawned = deferred(), heldLoad = deferred(), releaseLoad = deferred();
	let pauseHandshake = false, connections = 0, fetches = 0;
	const helpers: ReturnType<typeof makeHelper>[] = [];
	function makeHelper(id: number) {
		let nextPageId = 1;
		const owner = { alive: true, connected: true, failRetirement: false, holdNextLoad: false, failCloseExtra: false };
		const proc = Object.assign(new EventEmitter(), {
			exitCode: null as number | null,
			stdout: new EventEmitter(), stderr: new EventEmitter(),
			kill: () => { killed.push(id); owner.alive = false; owner.connected = false; proc.exitCode = 0; return true; },
		});
		type FakePageEntry = {
			page: EventEmitter & {
				id: number;
				primary: boolean;
				target(): { type(): string };
				url(): string;
				setRequestInterception(enabled: boolean): Promise<void>;
				setContent(): Promise<void>;
				goto(): Promise<void>;
				close(): Promise<void>;
			};
			owner: { failRetirement: boolean; holdNextLoad: boolean };
			guarded(): boolean;
			closed(): boolean;
			gotoCount(): number;
		};
		const pagesList: FakePageEntry[] = [];
		function makePage(primary: boolean): FakePageEntry {
			const pageId = nextPageId++;
			let liveDocument = false, guarded = false, closed = false, gotoCount = 0;
			const pageOwner = { failRetirement: false, holdNextLoad: false };
			const page = Object.assign(new EventEmitter(), {
				id: pageId,
				primary,
				target: () => ({ type: () => "page" }), url: () => "about:blank",
				setRequestInterception: async (enabled: boolean) => { guarded = enabled; },
				setContent: async () => {
					assert.equal(owner.alive, true);
					assert.equal(guarded, true);
					liveDocument = true;
					if (owner.holdNextLoad || pageOwner.holdNextLoad) {
						owner.holdNextLoad = false;
						pageOwner.holdNextLoad = false;
						heldLoad.resolve();
						await releaseLoad.promise;
					}
				},
				goto: async () => {
					gotoCount++;
					if (!owner.alive) throw new Error(`dead helper ${id}: goto`);
					if (liveDocument && (owner.failRetirement || pageOwner.failRetirement)) {
						throw new Error(`owned retirement failure ${id}:${pageId}`);
					}
					liveDocument = false;
				},
				close: async () => {
					if (!primary && owner.failCloseExtra) throw new Error(`close failed ${id}:${pageId}`);
					closed = true;
				},
			});
			const entry = {
				page,
				owner: pageOwner,
				guarded: () => guarded,
				closed: () => closed,
				gotoCount: () => gotoCount,
			};
			pagesList.push(entry);
			return entry;
		}
		const primaryEntry = makePage(true);
		const browserEvents = new EventEmitter();
		const browser = {
			get connected() { return owner.connected && owner.alive; },
			once: browserEvents.once.bind(browserEvents),
			pages: async () => {
				if (!owner.alive) throw new Error(`dead helper ${id}: pages`);
				return [primaryEntry.page];
			},
			...(opts.enableNewPage ? {
				newPage: async () => {
					if (!owner.alive) throw new Error(`dead helper ${id}: newPage`);
					if (opts.failNewPage) throw new Error("newPage disabled");
					return makePage(false).page;
				},
			} : {}),
			disconnectLocal() {
				owner.connected = false;
				browserEvents.emit("disconnected");
			},
		} as unknown as Browser & { disconnectLocal(): void };
		const handshake = () => proc.stdout.emit("data", Buffer.from(`BROWSER_SERVICE_CDP ${46000 + id}\n`));
		return {
			id,
			owner,
			proc,
			page: primaryEntry.page,
			pages: pagesList,
			browser,
			handshake,
			guarded: primaryEntry.guarded,
			gotoCount: primaryEntry.gotoCount,
		};
	}
	mock.method(childProcess, "spawn", (() => {
		const helper = makeHelper(helpers.length + 1);
		helpers.push(helper);
		spawned.resolve();
		if (!pauseHandshake) queueMicrotask(helper.handshake);
		return helper.proc;
	}) as unknown as typeof childProcess.spawn);
	syncBuiltinESMExports();
	mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
		fetches++;
		const id = Number(new URL(String(input)).port) - 46000;
		return new Response(JSON.stringify({ webSocketDebuggerUrl: `ws://owned.invalid/${id}` }));
	});
	mock.method(puppeteer, "connect", async (options: Parameters<typeof puppeteer.connect>[0]) => {
		connections++;
		const id = Number(new URL(options.browserWSEndpoint!).pathname.slice(1));
		const helper = helpers[id - 1]!;
		helper.owner.connected = true;
		return helper.browser;
	});
	return {
		helpers, killed, spawned, heldLoad, releaseLoad,
		connections: () => connections,
		fetches: () => fetches,
		pauseHandshake() { pauseHandshake = true; },
		releaseHandshakes() { pauseHandshake = false; for (const helper of helpers) helper.handshake(); },
		dispose() {
			// Mark mocks dead before restoring spawn: the next test must not reuse
			// this fixture's module-global helper, or start a real process.
			for (const helper of helpers) { helper.owner.alive = false; helper.owner.connected = false; helper.proc.exitCode = 0; }
			mock.restoreAll(); syncBuiltinESMExports();
		},
	};
}

it("a queued production demo acquires a fresh helper after the active helper cannot retire", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture();
	try {
		assert.equal((await realHeadless.runDemo("<p>warm</p>", { settleMs: 0 })).ok, true);
		const original = fixture.helpers[0]!;
		original.owner.failRetirement = true;
		original.owner.holdNextLoad = true;
		const first = realHeadless.runDemo("<p>failed retirement</p>", { settleMs: 0 });
		await fixture.heldLoad.promise;
		const second = realHeadless.runDemo("<p>queued success</p>", { settleMs: 0 });
		// Drain cached-import microtasks while the first document is explicitly
		// held; the queue must not acquire/capture another Browser yet.
		await setImmediate();
		const acquiredWhileHeld = fixture.connections();
		fixture.releaseLoad.resolve();
		const [failed, next] = await Promise.allSettled([first, second]);
		assert.equal(failed.status, "rejected");
		assert.match((failed as PromiseRejectedResult).reason.message, /Could not retire/);
		assert.equal(next.status, "fulfilled", "queued work must not retain the killed Browser");
		assert.equal((next as PromiseFulfilledResult<{ ok: boolean }>).value.ok, true);
		assert.equal(acquiredWhileHeld, 1, "warm connection is cached and reused while held");
		assert.deepEqual(fixture.killed, [1]);
		assert.equal(original.owner.alive, false, "the unretired original helper is discarded");
		assert.equal(original.guarded(), true);
		assert.equal(original.page.listenerCount("request"), 1, "guard remains until the failed helper is killed");
		assert.equal(fixture.helpers.length, 2);
		assert.equal(fixture.helpers[1]!.owner.alive, true);
		assert.equal(fixture.helpers[1]!.guarded(), false);
		assert.equal(fixture.helpers[1]!.page.listenerCount("request"), 0);
	} finally { fixture.dispose(); }
});

it("concurrent cold-start production demos cannot replace the helper whose retirement fails", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture();
	fixture.pauseHandshake();
	try {
		const first = realHeadless.runDemo("<p>cold failing helper</p>", { settleMs: 0 });
		await fixture.spawned.promise;
		const original = fixture.helpers[0]!;
		original.owner.failRetirement = true;
		const second = realHeadless.runDemo("<p>cold queued success</p>", { settleMs: 0 });
		await setImmediate();
		const spawnedBeforeHandshake = fixture.helpers.length;
		fixture.releaseHandshakes();
		const [failed, next] = await Promise.allSettled([first, second]);
		assert.equal(failed.status, "rejected");
		assert.match((failed as PromiseRejectedResult).reason.message, /Could not retire/);
		assert.equal(next.status, "fulfilled", "the queued job must start on its own fresh helper");
		assert.equal((next as PromiseFulfilledResult<{ ok: boolean }>).value.ok, true);
		assert.equal(spawnedBeforeHandshake, 1, "cold acquisition itself must be inside the page queue");
		assert.deepEqual(fixture.killed, [1], "never kill a later helper instead of the failed document's owner");
		assert.equal(original.owner.alive, false, "no original unretired helper remains alive");
		assert.equal(original.guarded(), true);
		assert.equal(original.page.listenerCount("request"), 1);
		assert.equal(fixture.helpers.length, 2);
		assert.equal(fixture.helpers[1]!.owner.alive, true);
		assert.equal(fixture.helpers[1]!.guarded(), false);
		assert.equal(fixture.helpers[1]!.page.listenerCount("request"), 0);
	} finally { fixture.dispose(); }
});

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

it("the helper shuts down after the idle timeout, never mid-request, and restarts lazily", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture();
	const previous = browserServiceIdleMs.current;
	browserServiceIdleMs.current = 60;
	try {
		assert.equal((await realHeadless.runDemo("<p>one</p>", { settleMs: 0 })).ok, true);
		await sleep(35);
		assert.deepEqual(fixture.killed, [], "not yet idle long enough");
		// Use resets the timer: a second job at +35ms keeps the first helper past +60ms.
		assert.equal((await realHeadless.runDemo("<p>two</p>", { settleMs: 0 })).ok, true);
		await sleep(35);
		assert.deepEqual(fixture.killed, [], "timer was reset by the second use");
		await sleep(80);
		assert.deepEqual(fixture.killed, [1], "idle helper is shut down");
		assert.equal(fixture.helpers.length, 1);
		assert.equal((await realHeadless.runDemo("<p>three</p>", { settleMs: 0 })).ok, true);
		assert.equal(fixture.helpers.length, 2, "next use lazily restarts the helper");
		// In flight past the timeout: must not be killed.
		fixture.helpers[1]!.owner.holdNextLoad = true;
		const held = realHeadless.runDemo("<p>held</p>", { settleMs: 0 });
		await fixture.heldLoad.promise;
		await sleep(150);
		assert.deepEqual(fixture.killed, [1], "never killed while a request is in flight");
		fixture.releaseLoad.resolve();
		assert.equal((await held).ok, true);
		await sleep(150);
		assert.deepEqual(fixture.killed, [1, 2], "idle again after the request finishes");
	} finally { browserServiceIdleMs.current = previous; fixture.dispose(); }
});

it("caches the Browser connection, skips redundant about:blank goto, and reconnects if disconnected", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture();
	try {
		assert.equal((await realHeadless.runDemo("<p>one</p>", { settleMs: 0 })).ok, true);
		assert.equal((await realHeadless.runDemo("<p>two</p>", { settleMs: 0 })).ok, true);
		assert.equal(fixture.helpers.length, 1);
		assert.equal(fixture.fetches(), 1, "cached connection avoids extra /json/version fetch");
		assert.equal(fixture.connections(), 1, "cached connection avoids extra puppeteer.connect");
		assert.equal(fixture.helpers[0]!.gotoCount(), 2, "one about:blank goto per run (no redundant double goto)");

		// Simulate a dropped CDP WebSocket while the helper process stays alive.
		fixture.helpers[0]!.browser.disconnectLocal();
		assert.equal((await realHeadless.runDemo("<p>three</p>", { settleMs: 0 })).ok, true);
		assert.equal(fixture.helpers.length, 1, "reuses live helper process");
		assert.equal(fixture.fetches(), 2, "re-fetches endpoint after disconnect");
		assert.equal(fixture.connections(), 2, "reconnects cleanly after disconnect");
	} finally { fixture.dispose(); }
});

it("warmUp starts the helper once, ignores repeated calls, and still shuts down when idle", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture();
	const previous = browserServiceIdleMs.current;
	browserServiceIdleMs.current = 60;
	try {
		assert.equal(typeof realHeadless.warmUp, "function");
		realHeadless.warmUp!();
		realHeadless.warmUp!();
		await sleep(20);
		assert.equal(fixture.helpers.length, 1, "deduplicates concurrent warmUp calls");
		assert.equal(fixture.connections(), 1);
		assert.deepEqual(fixture.killed, [], "warmed helper stays alive within idle window");
		await sleep(100);
		assert.deepEqual(fixture.killed, [1], "warmed idle helper shuts down after idle timeout");
	} finally { browserServiceIdleMs.current = previous; fixture.dispose(); }
});

it("pools up to 3 concurrent pages and falls back gracefully when newPage fails", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture({ enableNewPage: true });
	try {
		assert.equal((await realHeadless.runDemo("<p>warm</p>", { settleMs: 0 })).ok, true);
		const helper = fixture.helpers[0]!;
		helper.owner.holdNextLoad = true;
		const first = realHeadless.runDemo("<p>p1</p>", { settleMs: 0 });
		await fixture.heldLoad.promise;
		// While p1 is held on the primary page, p2 and p3 open extra pooled pages in parallel.
		const [second, third] = await Promise.all([
			realHeadless.runDemo("<p>p2</p>", { settleMs: 0 }),
			realHeadless.runDemo("<p>p3</p>", { settleMs: 0 }),
		]);
		assert.equal(second.ok, true);
		assert.equal(third.ok, true);
		assert.equal(helper.pages.length, 3, "pool grew to 3 pages");
		fixture.releaseLoad.resolve();
		assert.equal((await first).ok, true);
		assert.equal(fixture.helpers.length, 1);
		assert.deepEqual(fixture.killed, []);
	} finally { fixture.dispose(); }

	const failing = lifecycleFixture({ enableNewPage: true, failNewPage: true });
	try {
		assert.equal((await realHeadless.runDemo("<p>warm</p>", { settleMs: 0 })).ok, true);
		const helper = failing.helpers[0]!;
		helper.owner.holdNextLoad = true;
		const first = realHeadless.runDemo("<p>held</p>", { settleMs: 0 });
		await failing.heldLoad.promise;
		const second = realHeadless.runDemo("<p>queued</p>", { settleMs: 0 });
		await setImmediate();
		failing.releaseLoad.resolve();
		assert.equal((await first).ok, true);
		assert.equal((await second).ok, true);
		assert.equal(helper.pages.length, 1, "stayed on primary page when newPage failed");
	} finally { failing.dispose(); }
});

it("closes only an extra pooled page on retirement failure, and kills the helper if closing fails", { timeout: 5_000 }, async () => {
	const fixture = lifecycleFixture({ enableNewPage: true });
	try {
		assert.equal((await realHeadless.runDemo("<p>warm</p>", { settleMs: 0 })).ok, true);
		const helper = fixture.helpers[0]!;
		// Hold primary page so the next job opens an extra page.
		helper.pages[0]!.owner.holdNextLoad = true;
		const held = realHeadless.runDemo("<p>primary held</p>", { settleMs: 0 });
		await fixture.heldLoad.promise;
		// Trigger a second job to create extra page #2.
		assert.equal((await realHeadless.runDemo("<p>create extra</p>", { settleMs: 0 })).ok, true);
		assert.equal(helper.pages.length, 2);
		const extra = helper.pages[1]!;
		extra.owner.failRetirement = true;
		await assert.rejects(realHeadless.runDemo("<p>extra fail</p>", { settleMs: 0 }), /Could not retire/);
		assert.equal(extra.closed(), true, "tainted extra page is closed");
		assert.deepEqual(fixture.killed, [], "helper stays alive when extra page closes cleanly");
		fixture.releaseLoad.resolve();
		assert.equal((await held).ok, true);
	} finally { fixture.dispose(); }

	// Now fail closing an extra page: must kill the helper.
	const failingClose = lifecycleFixture({ enableNewPage: true });
	try {
		assert.equal((await realHeadless.runDemo("<p>warm</p>", { settleMs: 0 })).ok, true);
		const helper = failingClose.helpers[0]!;
		helper.pages[0]!.owner.holdNextLoad = true;
		const held = realHeadless.runDemo("<p>primary held</p>", { settleMs: 0 });
		await failingClose.heldLoad.promise;
		assert.equal((await realHeadless.runDemo("<p>create extra</p>", { settleMs: 0 })).ok, true);
		const extra = helper.pages[1]!;
		extra.owner.failRetirement = true;
		helper.owner.failCloseExtra = true;
		await assert.rejects(realHeadless.runDemo("<p>extra close fail</p>", { settleMs: 0 }), /Could not retire/);
		assert.deepEqual(failingClose.killed, [1], "helper is killed when extra page cannot be closed");
		failingClose.releaseLoad.resolve();
		await held.catch(() => {});
	} finally { failingClose.dispose(); }
});
