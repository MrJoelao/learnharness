/**
 * Study tracker client logic (components/study-tracker.ts) and the canonical
 * start gate used by Chat (chatHasStarted(canonicalMessages)).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SessionModel } from "../components/session-core.ts";
import { createStudyTracker, type StudySendResult } from "../components/study-tracker.ts";
import type { StudyInput } from "../src/core/contracts/study.ts";
import { chatHasStarted, STUDY_PING_MS } from "../src/core/study-time.ts";
import { newUserMessage } from "../src/core/native-messages.ts";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function makeHarness(sendImpl: (input: StudyInput) => Promise<StudySendResult> = async () => ({ ok: true })) {
	let focused = true;
	let tick: (() => void) | undefined;
	let intervalMs = 0;
	let cleared = false;
	const sent: StudyInput[] = [];
	const tracker = createStudyTracker({
		setInterval: (fn, ms) => {
			tick = fn;
			intervalMs = ms;
			return 1;
		},
		clearInterval: () => {
			cleared = true;
		},
		setTimeout: (fn) => {
			fn();
			return 2;
		},
		hasFocus: () => focused,
		randomId: () => "win1",
		send: async (input) => {
			sent.push(input);
			return sendImpl(input);
		},
	});
	return {
		tracker,
		sent,
		intervalMs: () => intervalMs,
		cleared: () => cleared,
		setFocus: (value: boolean) => {
			focused = value;
		},
		tick: () => tick?.(),
	};
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("createStudyTracker", () => {
	it("waits until started is true before sending active, then sends immediately on transition", async () => {
		const h = makeHarness();
		h.tracker.setChat("c1", false);
		h.tracker.focus();
		h.tracker.noteInput();
		h.tick();
		await flush();
		assert.deepEqual(h.sent, []);

		h.tracker.setChat("c1", true);
		await flush();
		assert.deepEqual(h.sent, [{ type: "active", chatId: "c1", windowId: "win1" }]);
		assert.equal(h.intervalMs(), STUDY_PING_MS);

		h.tracker.dispose();
		assert.equal(h.cleared(), true);
	});

	it("waits for canonicalMessages to contain a persisted message before sending active", async () => {
		const post = deferred<Response>();
		const record = deferred<Response>();
		const accepted = deferred<void>();
		const h = makeHarness();
		const model = new SessionModel({
			chatId: "c1",
			initialMessages: [],
			fetch: async (url) => {
				if (String(url) === "/api/chat") return post.promise;
				if (String(url).endsWith("/stream")) return new Response("data: [DONE]\n\n");
				return record.promise;
			},
			onChange: () => {
				h.tracker.setChat("c1", chatHasStarted(model.getState().canonicalMessages));
			},
		});

		h.tracker.setChat("c1", chatHasStarted(model.getState().canonicalMessages));
		const sending = model.send({ type: "text", text: "first message" }, () => accepted.resolve());

		// Optimistic message is visible in nativeMessages, but not yet persisted on the server.
		assert.equal(chatHasStarted(model.getState().nativeMessages), true);
		assert.equal(chatHasStarted(model.getState().canonicalMessages), false);
		await flush();
		assert.deepEqual(h.sent, []);

		post.resolve(Response.json({ ok: true }));
		await accepted.promise;
		assert.equal(chatHasStarted(model.getState().canonicalMessages), false);
		await flush();
		assert.deepEqual(h.sent, []);

		record.resolve(Response.json({ messages: [newUserMessage("first message")] }));
		assert.equal(await sending, true);
		assert.equal(chatHasStarted(model.getState().canonicalMessages), true);
		await flush();
		assert.deepEqual(h.sent, [{ type: "active", chatId: "c1", windowId: "win1" }]);

		h.tracker.dispose();
	});

	it("defensively retries on the next tick after chat_not_started and stops retrying after ok", async () => {
		let calls = 0;
		const h = makeHarness(async () => {
			calls++;
			return calls === 1 ? { ok: false, error: "chat_not_started" } : { ok: true };
		});

		h.tracker.setChat("c1", true);
		await flush();
		assert.equal(h.sent.length, 1);

		h.tick();
		await flush();
		assert.equal(h.sent.length, 2);

		h.tick();
		await flush();
		assert.equal(h.sent.length, 2);

		h.tracker.dispose();
	});
});
