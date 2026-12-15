/**
 * Demo pages run model-written markup. They must load in
 * memory (opaque origin), never as a file:// document that can read local
 * files, and requests for schemes other than web/data ones are aborted while
 * they run. The helper's page is reused, so the filter must come off again.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isIsolatedPageRequestAllowed, loadIsolatedPage, runDemoOnPage } from "../src/agent/subagents/headless.ts";

type RequestHandler = (request: unknown) => void;

function fakePage(opts: { url?: string; setContentError?: Error; resetError?: Error } = {}) {
	const calls: string[] = [];
	const handlers = new Map<string, Set<RequestHandler>>();
	let current = opts.url ?? "about:blank";
	const page = {
		url: () => current,
		goto: async (url: string) => {
			calls.push(`goto ${url}`);
			if (opts.resetError) throw opts.resetError;
			current = url;
			return null;
		},
		setContent: async (html: string, options: { waitUntil?: string }) => {
			calls.push(`setContent ${html} ${options.waitUntil}`);
			if (opts.setContentError) throw opts.setContentError;
		},
		setRequestInterception: async (on: boolean) => {
			calls.push(`interception ${on}`);
		},
		on: (event: string, handler: RequestHandler) => {
			calls.push(`on ${event}`);
			if (!handlers.has(event)) handlers.set(event, new Set());
			handlers.get(event)!.add(handler);
			return page;
		},
		off: (event: string, handler: RequestHandler) => {
			calls.push(`off ${event}`);
			handlers.get(event)?.delete(handler);
			return page;
		},
		evaluate: async (probe: string) => {
			calls.push(`evaluate ${probe}`);
			return true;
		},
	};
	const emit = (event: string, value: unknown) => { for (const handler of handlers.get(event) ?? []) handler(value); };
	/** Send one request through every registered handler; returns what they decided. */
	const request = (url: string) => {
		const decisions: string[] = [];
		const req = {
			url: () => url,
			continue: async () => void decisions.push("continue"),
			abort: async (reason: string) => void decisions.push(`abort ${reason}`),
		};
		emit("request", req);
		return decisions;
	};
	return { page: page as unknown as Parameters<typeof runDemoOnPage>[0], calls, request, emit, requestListenerCount: () => handlers.get("request")?.size ?? 0 };
}

describe("isolated page request filter", () => {
	it("allows web, data, blob and about URLs", () => {
		for (const url of [
			"https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js",
			"http://example.com/x.js",
			"data:image/png;base64,AAAA",
			"blob:null/1b4e28ba-2fa1-11d2-883f-0016d3cca427",
			"about:blank",
		]) {
			assert.equal(isIsolatedPageRequestAllowed(url), true, url);
		}
	});

	it("rejects file and browser-internal URLs, whatever their case", () => {
		for (const url of [
			"file:///etc/passwd",
			"FILE:///Users/someone/.ssh/id_ed25519",
			"file://localhost/C:/Users/someone/auth.json",
			"chrome://settings",
			"devtools://devtools/bundled/inspector.html",
			"chrome-extension://abc/x.js",
			"not a url",
		]) {
			assert.equal(isIsolatedPageRequestAllowed(url), false, url);
		}
	});
});

describe("loadIsolatedPage", () => {
	it("writes the markup into about:blank with the filter on, never navigating to a file", async () => {
		const fake = fakePage();
		const cleanup = await loadIsolatedPage(fake.page, "<p>demo</p>");
		assert.deepEqual(fake.calls, ["on request", "interception true", "setContent <p>demo</p> load"]);
		assert.ok(!fake.calls.some((call) => call.includes("file:")));
		assert.deepEqual(fake.request("https://cdn.example/lib.js"), ["continue"]);
		assert.deepEqual(fake.request("file:///etc/passwd"), ["abort accessdenied"]);
		await cleanup();
	});

	it("cleanup removes the filter so the reused helper page is left as it was", async () => {
		const fake = fakePage();
		const cleanup = await loadIsolatedPage(fake.page, "<p>demo</p>");
		fake.calls.length = 0;
		await cleanup();
		assert.deepEqual(fake.calls, ["goto about:blank", "interception false", "off request"]);
		await cleanup();
		assert.equal(fake.calls.length, 3, "retirement is idempotent");
		assert.equal(fake.requestListenerCount(), 0);
	});

	it("moves off any other document first, since setContent keeps the current origin", async () => {
		const fake = fakePage({ url: "file:///tmp/previous.html" });
		const cleanup = await loadIsolatedPage(fake.page, "<p>demo</p>");
		assert.deepEqual(fake.calls.slice(0, 3), ["on request", "interception true", "goto about:blank"]);
		assert.ok(fake.calls.indexOf("goto about:blank") < fake.calls.findIndex((call) => call.startsWith("setContent")));
		await cleanup();
	});

	it("cleans up and rethrows when the page fails to load", async () => {
		const fake = fakePage({ setContentError: new Error("Navigation timeout of 30000 ms exceeded") });
		await assert.rejects(loadIsolatedPage(fake.page, "<p>demo</p>"), /Navigation timeout/);
		assert.deepEqual(fake.calls.slice(-3), ["goto about:blank", "interception false", "off request"]);
		assert.equal(fake.requestListenerCount(), 0);
	});

	it("keeps guarding if retirement fails rather than releasing a live document", async () => {
		const fake = fakePage({ resetError: new Error("reset failed") });
		const cleanup = await loadIsolatedPage(fake.page, "<p>demo</p>");
		await assert.rejects(cleanup(), /Could not retire/);
		assert.equal(fake.requestListenerCount(), 1);
		assert.deepEqual(fake.request("file:///canary"), ["abort accessdenied"]);
		assert.ok(!fake.calls.includes("interception false"));
	});

	it("allows only self-contained widget resources while retaining inline markup", async () => {
		const fake = fakePage();
		const cleanup = await loadIsolatedPage(fake.page, '<!doctype html><html lang="en"><head><title>Widget</title></head><body style="color: red">Widget</body></html>', true);
		assert.match(fake.calls[2]!, /^setContent <!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy"[^>]+><title>Widget<\/title>/);
		assert.match(fake.calls[2]!, /<body style="color: red">Widget<\/body>/);
		assert.deepEqual(fake.request("https://cdn.example/lib.js"), ["abort accessdenied"]);
		assert.deepEqual(fake.request("data:image/png;base64,AAAA"), ["continue"]);
		assert.deepEqual(fake.request("blob:null/example"), ["continue"]);
		await cleanup();
		assert.equal(fake.requestListenerCount(), 0);
	});

	it("releases a widget's observation window and skips the probe once a delayed fault rejects it", async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const fake = fakePage();
		const loaded = Promise.withResolvers<void>();
		const invalidated: string[] = [];
		const attempt = runDemoOnPage(fake.page, "<p>widget</p>", {
			widget: true,
			settleMs: 2000,
			probe: "true",
			onLoaded: () => {
				setTimeout(() => fake.emit("pageerror", new Error("failed after load")), 500);
				loaded.resolve();
			},
			onLoadInvalidated: () => { invalidated.push("withdrawn"); },
		});
		await loaded.promise;
		t.mock.timers.tick(500);
		const result = await attempt;
		assert.equal(result.ok, false);
		assert.deepEqual(result.pageErrors, ["failed after load"]);
		assert.deepEqual(invalidated, ["withdrawn"]);
		assert.ok(!fake.calls.includes("evaluate true"));
		assert.equal(fake.requestListenerCount(), 0);
	});
});
