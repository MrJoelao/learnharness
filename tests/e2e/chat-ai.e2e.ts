import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Page } from "puppeteer-core";
import { longText } from "../../src/agent/test-provider/text.ts";
import type { ChatRecord } from "../../src/core/contracts/chat.ts";
import { type E2EContext, MOD_KEY, settle as harnessSettle, startContext, withEvidence, scaled } from "./harness.ts";

const UI_TIMEOUT = scaled(30_000);
// The first turn of a fresh instance compiles /chat/[id] and the chat routes on demand.
const FIRST_TURN_TIMEOUT = scaled(120_000);
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "ui", "test-provider-scripts", "e2e-chat.json");
const COMPOSER = '[role="textbox"]';
const STOP = 'button[aria-label="Stop"]';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("e2e chat with the scripted provider", { timeout: scaled(900_000) }, () => {
	let ctx: E2EContext;

	before(async () => {
		ctx = await startContext("streaming", { testProviderScript: SCRIPT });
	}, { timeout: scaled(540_000) });

	after(async () => {
		await ctx?.stop();
	});

	const settle = (page: Page) => harnessSettle(page, UI_TIMEOUT);
	const mainText = (page: Page) => page.evaluate(() => document.querySelector("main")?.innerText ?? "");
	const waitMainText = (page: Page, needle: string, timeout: number) =>
		page.waitForFunction((n) => (document.querySelector("main")?.innerText ?? "").includes(n), { timeout }, needle);
	/** A turn is over when the composer button is no longer Stop and the thinking spinner is gone. */
	const waitIdle = (page: Page, timeout: number) =>
		page.waitForFunction((stop) => !document.querySelector(stop) && !document.querySelector('[data-testid="braille-spinner"]'), { timeout }, STOP);

	/** Type into the composer and submit with the app's send shortcut: Enter, or the platform modifier + Enter. */
	async function send(page: Page, text: string, withMod = false): Promise<void> {
		const composer = await page.waitForSelector(COMPOSER, { timeout: UI_TIMEOUT });
		await composer?.click();
		await page.keyboard.type(text);
		if (withMod) await page.keyboard.down(MOD_KEY);
		await page.keyboard.press("Enter");
		if (withMod) await page.keyboard.up(MOD_KEY);
	}

	/** Open a new chat and send the first message; resolves once the page has moved to /chat/<id>. */
	async function startChat(page: Page, text: string): Promise<string> {
		await page.goto(`${ctx.baseUrl}/chat/new`);
		await settle(page);
		await send(page, text);
		await page.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname), { timeout: FIRST_TURN_TIMEOUT });
		return new URL(page.url()).pathname;
	}

	it("streaming: user message appears, text grows progressively, markdown and code render, reload keeps it", async () => {
		await withEvidence(ctx, "chat-ai: streaming", async (page) => {
			const chatPath = await startChat(page, "please stream a long answer");
			await page.waitForSelector('[data-testid="user-message"]', { timeout: UI_TIMEOUT });
			assert.ok((await mainText(page)).includes("please stream a long answer"), "user message text not shown");

			const sentences = longText(8, "e2e-stream", 2)
				.replace(/```[\s\S]*?```/g, "")
				.match(/[A-Z][a-z]+(?: [a-z]+)+\./g) ?? [];
			const samples: number[] = [];
			const deadline = Date.now() + FIRST_TURN_TIMEOUT;
			while (Date.now() < deadline) {
				const text = await mainText(page);
				if (text.includes("Velvet")) samples.push(sentences.filter((sentence) => text.includes(sentence)).length);
				if (samples.length > 0 && (await page.$(STOP)) === null && (await page.$('[data-testid="braille-spinner"]')) === null) break;
				await sleep(700);
			}
			const growth = samples.filter((n, i) => i === 0 || n > (samples[i - 1] ?? n));
			assert.ok(growth.length >= 3, `expected the visible text to grow over at least 3 samples, got ${JSON.stringify(samples)}`);
			assert.ok(samples.every((n, i) => i === 0 || n >= (samples[i - 1] ?? n)), `completed sentences disappeared while streaming: ${JSON.stringify(samples)}`);

			assert.equal(samples.at(-1), sentences.length, "streaming reply lost complete sentences");

			const rendered = async () => ({
				code: await page.$$eval("main pre", (els) => els.map((e) => e.textContent ?? "")),
				text: await mainText(page),
			});
			let r = await rendered();
			assert.ok(r.code.some((c) => c.includes("export function nebula0")), `code block missing: ${JSON.stringify(r.code)}`);
			assert.ok(!r.text.includes("```") && !r.text.includes("## Velvet"), "markdown syntax is shown raw");
			assert.ok((await page.$("main h2")) !== null, "the ## heading did not render as a heading");

			await page.reload();
			await page.waitForSelector('[data-testid="user-message"]', { timeout: UI_TIMEOUT });
			await waitMainText(page, "Granite signal nebula", UI_TIMEOUT);
			await settle(page);
			r = await rendered();
			assert.equal(new URL(page.url()).pathname, chatPath);
			assert.ok(r.text.includes("please stream a long answer"), "user message lost after reload");
			assert.ok(r.code.some((c) => c.includes("export function timber1")), "code blocks lost after reload");
		});
	});

	it("cancellation: Stop mid-stream ends generation, keeps the partial text and returns to idle", async () => {
		await withEvidence(ctx, "chat-ai: cancellation", async (page) => {
			// Compile the dev route before starting a turn with a finite reply.
			const warmup = await fetch(`${ctx.baseUrl}/api/activity/abort`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind: "turn", id: "e2e-cancellation-warmup" }),
				signal: AbortSignal.timeout(FIRST_TURN_TIMEOUT),
			});
			assert.equal(warmup.status, 409);
			const chatPath = await startChat(page, "please cancel this one");
			const replyStart = "This reply starts late";
			await waitMainText(page, replyStart, FIRST_TURN_TIMEOUT);
			const [abort] = await Promise.all([
				page.waitForResponse((response) =>
					response.url() === `${ctx.baseUrl}/api/activity/abort` && response.request().method() === "POST",
				{ timeout: UI_TIMEOUT }),
				page.locator(`[data-testid="composer"] ${STOP}`).click(),
			]);
			assert.equal(abort.status(), 200, "Stop did not reach a running server turn");

			// The composer can become idle as soon as the client detaches. The
			// final partial is saved when the server finishes aborting the turn.
			const settled = await page.waitForFunction(async (apiPath) => {
				const response = await fetch(apiPath);
				if (!response.ok) return false;
				const chat: ChatRecord & { turnInFlight: boolean } = await response.json();
				if (chat.turnInFlight) return false;
				const assistant = chat.messages.findLast((message) => message.role === "assistant");
				return {
					stopReason: assistant?.stopReason,
					text: assistant?.content.filter((block) => block.type === "text").map((block) => block.text).join("").trimEnd() ?? "",
				};
			}, { polling: 250, timeout: UI_TIMEOUT }, chatPath.replace("/chat/", "/api/chats/"));
			const final = await settled.jsonValue();
			assert.ok(final, "no settled turn record");
			assert.equal(final.stopReason, "aborted");
			const repetitions = final.text.split(replyStart).length - 1;
			assert.ok(repetitions >= 1 && repetitions < 20, `expected a partial reply, got ${repetitions} of 20 repetitions`);
			await waitMainText(page, final.text, UI_TIMEOUT);
			await waitIdle(page, UI_TIMEOUT);
			const send = await page.$eval('[data-testid="composer"] button[type="submit"]', (b) => ({ label: b.getAttribute("aria-label"), disabled: (b as HTMLButtonElement).disabled }));
			assert.deepEqual(send, { label: "Send", disabled: true }, "composer did not return to the idle Send state");
		});
	});

	it("error: the scripted failure shows the error UI and the next turn recovers (Mod+Enter sends)", async () => {
		await withEvidence(ctx, "chat-ai: error and recovery", async (page) => {
			await startChat(page, "please boom");
			await waitMainText(page, "is receiving too many requests", FIRST_TURN_TIMEOUT);
			await page.click('[data-testid="turn-error-details"] summary');
			await waitMainText(page, "rate_limit: Too many requests (scripted)", UI_TIMEOUT);
			await page.waitForSelector('[data-testid="retry-failed-turn"]', { timeout: UI_TIMEOUT });
			await waitIdle(page, UI_TIMEOUT);
			await send(page, "now recover", true);
			await waitMainText(page, "Recovered after the scripted error.", UI_TIMEOUT);
			await waitIdle(page, UI_TIMEOUT);
			assert.equal(await page.$('[data-testid="retry-failed-turn"]'), null, "the error UI stayed after a successful turn");
			assert.ok(!(await mainText(page)).includes("Something went wrong"), "the error text stayed after a successful turn");
		});
	});

	it("tool call: the tool step is rendered and the follow-up reply arrives", async () => {
		await withEvidence(ctx, "chat-ai: tool call", async (page) => {
			await startChat(page, "please use a tool");
			await waitMainText(page, "The listing is above.", FIRST_TURN_TIMEOUT);
			await waitIdle(page, UI_TIMEOUT);
			const card = await page.$eval('[data-testid="tool-call-card"]', (el) => (el as HTMLElement).innerText);
			assert.ok(/\bLS\b/.test(card), `tool card does not name the ls tool: ${card}`);
			const text = await mainText(page);
			assert.ok(text.indexOf("Listing the folder.") < text.indexOf("The listing is above."), "intro text must come before the follow-up reply");
		});
	});

	describe("browser Back", () => {
		const RECOVERED = "Recovered after the scripted error.";
		const userMessage = 'main [data-testid="user-message"]:not([inert] *)';
		const userMessages = (page: Page) => page.$$eval(userMessage, (els) =>
			els.filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible").length);
		const readChat = async (id: string): Promise<ChatRecord & { turnInFlight: boolean }> => (await fetch(`${ctx.baseUrl}/api/chats/${id}`)).json();
		const idOf = (chatPath: string) => chatPath.replace("/chat/", "");
		/** The seeded chat: it holds a conversation from the start. */
		async function seededChat(): Promise<string> {
			const { chats }: { chats: Array<{ id: string; title: string }> } = await (await fetch(`${ctx.baseUrl}/api/chats`)).json();
			const seeded = chats.find((chat) => chat.title === "Learning about plants");
			assert.ok(seeded, "the demo seed has no chat");
			return seeded.id;
		}
		async function openRow(page: Page, id: string): Promise<void> {
			const row = `[data-testid="session-row"][data-session-id="${id}"]`;
			await page.waitForSelector(row, { timeout: UI_TIMEOUT });
			await page.$eval(row, (el) => (el as HTMLElement).click());
			await page.waitForFunction((p) => location.pathname === p, { timeout: UI_TIMEOUT }, `/chat/${id}`);
			await page.waitForSelector(userMessage, { visible: true, timeout: UI_TIMEOUT });
		}
		async function goBack(page: Page, id: string): Promise<void> {
			await page.evaluate(() => history.back());
			await page.waitForFunction((p) => location.pathname === p, { timeout: UI_TIMEOUT }, `/chat/${id}`);
		}

		it("two chats that were already filled keep their messages", async () => {
			await withEvidence(ctx, "chat-ai: back to a filled chat", async (page) => {
				const b = await seededChat();
				const a = idOf(await startChat(page, "please recover this chat"));
				await waitMainText(page, RECOVERED, FIRST_TURN_TIMEOUT);
				await waitIdle(page, UI_TIMEOUT);
				// A document load renders the page data with the messages in it.
				await page.reload();
				await waitMainText(page, RECOVERED, UI_TIMEOUT);
				await settle(page);
				await openRow(page, b);
				await goBack(page, a);
				await waitMainText(page, RECOVERED, UI_TIMEOUT);
				assert.equal(await userMessages(page), 1);
			});
		});

		it("a chat opened empty shows the messages that arrived since", async () => {
			await withEvidence(ctx, "chat-ai: back to a chat filled after it opened", async (page) => {
				const b = await seededChat();
				const a = idOf(await startChat(page, "please recover the lesson"));
				await waitMainText(page, RECOVERED, FIRST_TURN_TIMEOUT);
				await waitIdle(page, UI_TIMEOUT);
				await settle(page);
				await openRow(page, b);
				await goBack(page, a);
				await waitMainText(page, RECOVERED, UI_TIMEOUT);
				assert.equal(await userMessages(page), 1);
			});
		});

		it("a reply still running on return keeps streaming into the chat", async () => {
			await withEvidence(ctx, "chat-ai: back to a running reply", async (page) => {
				const b = await seededChat();
				const a = idOf(await startChat(page, "please stream the lesson"));
				await waitMainText(page, "Velvet", FIRST_TURN_TIMEOUT);
				await openRow(page, b);
				await goBack(page, a);
				assert.equal((await readChat(a)).turnInFlight, true, "the reply ended before the return");
				await waitMainText(page, "please stream the lesson", UI_TIMEOUT);
				await waitMainText(page, "Velvet", UI_TIMEOUT);
				const early = (await mainText(page)).length;
				await page.waitForFunction((n) => (document.querySelector("main")?.innerText.length ?? 0) > n, { timeout: UI_TIMEOUT }, early);
				await waitIdle(page, FIRST_TURN_TIMEOUT);
				assert.equal(await userMessages(page), 1);
				assert.equal((await readChat(a)).messages.filter((m) => m.role === "user").length, 1);
			});
		});

		it("sources added before leaving survive an edit made after Back", async () => {
			await withEvidence(ctx, "chat-ai: back and edit the sources", async (page) => {
				const b = await seededChat();
				const a = idOf(await startChat(page, "please recover the sources"));
				await waitMainText(page, RECOVERED, FIRST_TURN_TIMEOUT);
				await waitIdle(page, UI_TIMEOUT);
				const addSource = async (url: string) => {
					await page.locator('[data-testid="session-tool-sources"]').click();
					await page.locator('[data-testid="references-url-input"]').click();
					await page.keyboard.type(url);
					const [put] = await Promise.all([
						page.waitForResponse((response) => response.url().endsWith(`/api/chats/${a}/references`), { timeout: UI_TIMEOUT }),
						page.locator('[data-testid="references-add-url"]').click(),
					]);
					assert.equal(put.status(), 200);
					await page.keyboard.press("Escape");
				};
				await addSource("https://x.example/");
				await openRow(page, b);
				await goBack(page, a);
				await addSource("https://y.example/");
				assert.deepEqual((await readChat(a)).references?.map((r) => r.value), ["https://x.example/", "https://y.example/"]);
			});
		});

		it("a delivered ?prompt= is not sent a second time", async () => {
			await withEvidence(ctx, "chat-ai: back to a delivered prompt", async (page) => {
				const b = await seededChat();
				const created = await fetch(`${ctx.baseUrl}/api/chats`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Prompt link" }) });
				const { id: a }: { id: string } = await created.json();
				const sends: string[] = [];
				page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/chat") sends.push(request.postData() ?? ""); });
				await page.goto(`${ctx.baseUrl}/chat/${a}?prompt=${encodeURIComponent("please recover the prompt")}`);
				await waitMainText(page, RECOVERED, FIRST_TURN_TIMEOUT);
				await waitIdle(page, UI_TIMEOUT);
				assert.equal(sends.length, 1);
				await openRow(page, b);
				await goBack(page, a);
				await waitMainText(page, RECOVERED, UI_TIMEOUT);
				await settle(page);
				assert.equal(sends.length, 1, `the prompt was sent again: ${sends.join("\n")}`);
				assert.equal((await readChat(a)).messages.filter((m) => m.role === "user").length, 1);
			});
		});
	});
});
