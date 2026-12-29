import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { Home } from "../components/home.tsx";
import { NewSession } from "../components/new-session.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

/**
 * A start pressed before the teaching styles and the model catalog are read
 * must wait for them: a failed start retried unchanged is ONE session.
 */

Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: class { observe() {} unobserve() {} disconnect() {} } });

type Read = "styles" | "settings" | "models";
const STYLES = ["socratic", "guided-lesson", "productive-failure"].map((id) => ({ id, name: id, description: id, icon: "Brain", builtin: true }));

/** In-memory server whose three start reads can be held back or made to fail. */
function server(opts: { hold?: Read[]; fail?: Read[] } = {}) {
	const creations: unknown[] = [];
	const gates = new Map<Read, { wait: Promise<void>; open: () => void }>();
	for (const read of opts.hold ?? []) {
		let open!: () => void;
		const wait = new Promise<void>((resolve) => { open = resolve; });
		gates.set(read, { wait, open });
	}
	const state = { strong: "m", hangModels: false, keyPresent: true, unset: false };
	const read = async (name: Read, body: () => unknown) => {
		await gates.get(name)?.wait;
		return opts.fail?.includes(name) ? new Response("unavailable", { status: 500 }) : Response.json(body());
	};
	const f = (async (input: string, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (url === "/api/styles") return read("styles", () => ({ styles: STYLES, hiddenBuiltins: [] }));
		if (url === "/api/settings") return read("settings", () => ({ settings: { teaching: { lastStyleId: "guided-lesson" } } }));
		if (url === "/api/models") {
			if (state.hangModels) return new Promise<Response>(() => {});
			return read("models", () => {
				const pin = { model: { provider: "p", id: state.strong } };
				const slot = state.unset ? null : pin;
				return { models: ["m", "n"].map((id) => ({ provider: "p", id, name: id, supportedLevels: ["off"] })), defaults: null, rolePins: {}, slots: { strong: slot, cheap: slot, vision: slot }, providers: [{ keyPresent: state.keyPresent }] };
			});
		}
		if (url === "/api/chats" && method === "POST") {
			creations.push(JSON.parse(String(init!.body)));
			return Response.json({ id: `c_${creations.length}` });
		}
		if (url === "/api/keys") return Response.json({ providers: [], keys: [] });
		if (url === "/api/graph") return Response.json({ propositions: [], chains: [], sessions: {}, fileSources: {} });
		if (url === "/api/graph/sources") return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
		if (url === "/api/chats") return Response.json({ chats: [] });
		if (url === "/api/graph/costs") return new Response("unavailable", { status: 503 });
		return Response.json({});
	}) as typeof fetch;
	const hold = (name: Read) => {
		let open!: () => void;
		const wait = new Promise<void>((resolve) => { open = resolve; });
		gates.set(name, { wait, open });
	};
	return { f, creations, state, hold, open: (...reads: Read[]) => act(async () => { for (const r of reads) gates.get(r)!.open(); await tick(); }) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const settle = () => act(tick);
const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const tid = (id: string) => q(`[data-testid="${id}"]`)!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new window.Event("click", { bubbles: true })); });
const form = () => q('[data-testid="composer"]')!;
const starting = () => form().getAttribute("aria-busy") === "true";

async function typeTopic(text: string) {
	const root = q("[data-file-path-input]")!;
	const fire = (type: string) => act(async () => {
		const e = new window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(e, { inputType: "insertText", isComposing: false });
		root.dispatchEvent(e);
	});
	await fire("beforeinput");
	root.replaceChildren(document.createTextNode(text));
	await fire("input");
}

const submit = async () => {
	await act(async () => { form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	await settle();
};

type Surface = "home" | "new teach" | "new practice";

async function withSurface(surface: Surface, s: ReturnType<typeof server>, run: (storage: { refuse: boolean }, unmount: () => Promise<void>) => Promise<void>, strictMode = false) {
	const storage = { refuse: false };
	const data = new Map<string, string>();
	const saved = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { if (storage.refuse) throw new Error("fixture quota refusal"); data.set(key, value); },
		removeItem: (key: string) => { data.delete(key); },
	} });
	const element = surface === "home" ? <Home initialConfigured rendering={false} />
		: <NewSession initialConfigured mode={surface === "new practice" ? "practice" : "teach"} />;
	const fixture = await mountPluginChrome({ activate() {} }, element, { pathname: surface === "home" ? "/" : "/chat/new", fetch: s.f, strictMode });
	try {
		await settle();
		await run(storage, () => fixture.render(null));
	} finally {
		// The model catalog is module state: drop it so the next test starts unread.
		s.state.hangModels = true;
		await act(async () => { notifySettingsSaved("keys"); });
		await fixture.close();
		if (saved) Object.defineProperty(globalThis, "sessionStorage", saved);
		else Reflect.deleteProperty(globalThis, "sessionStorage");
	}
}

for (const surface of ["home", "new teach"] as const) {
	it(`${surface}: a start before the reads waits, and its retry reuses the one session`, async () => {
		const s = server({ hold: ["styles", "settings", "models"] });
		await withSurface(surface, s, async (storage) => {
			storage.refuse = true;
			await typeTopic("orbits");
			await submit();
			assert.equal(starting(), true, "busy while waiting");
			await submit();
			assert.equal(s.creations.length, 0);
			await s.open("styles", "models");
			assert.equal(s.creations.length, 0, "the last used style is still unread");
			await s.open("settings");
			assert.deepEqual(s.creations, [{ title: "orbits", styleId: "guided-lesson" }]);
			assert.equal(starting(), false);
			storage.refuse = false;
			await submit();
			assert.equal(s.creations.length, 1, "exactly one session");
		});
	});

	it(`${surface}: failed style and catalog reads do not leave the start stuck`, async () => {
		const s = server({ hold: ["styles", "settings", "models"], fail: ["styles", "settings", "models"] });
		await withSurface(surface, s, async () => {
			await typeTopic("orbits");
			await submit();
			assert.equal(s.creations.length, 0);
			await s.open("styles", "settings", "models");
			assert.deepEqual(s.creations, [{ title: "orbits" }]);
		});
	});

	it(`${surface}: a style or model changed between attempts is a new session`, async () => {
		const s = server();
		await withSurface(surface, s, async (storage) => {
			storage.refuse = true;
			await typeTopic("orbits");
			await submit();
			await click(tid("teaching-style-productive-failure"));
			await submit();
			assert.equal(s.creations.length, 2);
			s.state.strong = "n";
			await act(async () => { notifySettingsSaved("models"); await tick(); });
			await submit();
			assert.equal(s.creations.length, 3);
			await submit();
			assert.equal(s.creations.length, 3);
		});
	});

	it(`${surface}: a guard that stops the waiting start leaves the form usable`, async () => {
		const s = server({ hold: ["models"] });
		s.state.strong = "gone";
		await withSurface(surface, s, async () => {
			let opened = 0;
			window.addEventListener("lh:kbd-open-model-picker", () => { opened++; });
			await typeTopic("orbits");
			await submit();
			assert.equal(opened, 0, "the guard waits for the catalog");
			await s.open("models");
			assert.equal(opened, 1);
			assert.equal(s.creations.length, 0);
			assert.equal(starting(), false);
			s.state.strong = "m";
			await act(async () => { notifySettingsSaved("models"); await tick(); });
			await submit();
			assert.equal(s.creations.length, 1);
		});
	});
}

for (const surface of ["home", "new teach"] as const) {
	for (const fails of [false, true]) {
		it(`${surface}: a start waits for the refresh of a cached catalog${fails ? ", and keeps the cached one when it fails" : ""}`, async () => {
			const opts: { fail: Read[] } = { fail: [] };
			const s = server(opts);
			await withSurface(surface, s, async (storage) => {
				storage.refuse = true;
				await typeTopic("orbits");
				s.hold("models");
				s.state.strong = "n";
				await act(async () => { notifySettingsSaved("models"); await tick(); });
				await submit();
				assert.equal(s.creations.length, 0, "the cached Strong model is not used yet");
				if (fails) opts.fail.push("models");
				await s.open("models");
				assert.equal(s.creations.length, 1);
				storage.refuse = false;
				await submit();
				assert.equal(s.creations.length, 1, "exactly one session");
			});
		});
	}
}

for (const surface of ["home", "new teach"] as const) {
	it(`${surface}: closing the setup dialog a waiting start opened returns the focus to the composer`, async () => {
		const s = server({ hold: ["models"] });
		s.state.keyPresent = false;
		await withSurface(surface, s, async () => {
			const field = q("[data-file-path-input]")!;
			await typeTopic("orbits");
			await act(async () => { field.focus(); });
			await submit();
			// The test DOM leaves the focus on an element that turns inert.
			(document as unknown as { body: HTMLElement }).body.focus();
			await s.open("models");
			assert.ok(tid("setup-dialog"), "the setup dialog opened");
			await click(tid("setup-close"));
			await settle();
			assert.equal(q('[data-testid="setup-dialog"]'), null);
			assert.equal(document.activeElement, field);
		});
	});
}

for (const surface of ["home", "new teach"] as const) {
	it(`${surface}: Escape on the model picker a waiting start opened returns the focus to the composer`, async () => {
		const s = server({ hold: ["models"] });
		s.state.strong = "gone";
		await withSurface(surface, s, async () => {
			const field = q("[data-file-path-input]")!;
			await typeTopic("orbits");
			await act(async () => { field.focus(); });
			await submit();
			(document as unknown as { body: HTMLElement }).body.focus();
			await s.open("models");
			assert.ok(tid("model-menu"), "the picker opened");
			await act(async () => { document.activeElement!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); await tick(); });
			assert.equal(q('[data-testid="model-menu"]'), null);
			assert.equal(document.activeElement, field);
		});
	});
}

/** Submits with mocked timers, so the start deadline passes only when ticked. */
async function withStartDeadline(run: (tick: (ms: number) => Promise<void>) => Promise<void>) {
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		await act(async () => { form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		await run((ms) => act(async () => { mock.timers.tick(ms); }));
	} finally {
		mock.timers.reset();
	}
}

for (const surface of ["home", "new teach"] as const) {
	for (const [name, hold, body] of [
		["catalog", ["models"], { title: "orbits", styleId: "guided-lesson" }],
		["styles", ["styles", "settings"], { title: "orbits" }],
	] as const) {
		it(`${surface}: a ${name} read that never answers starts the session after the deadline, not before`, async () => {
			const s = server({ hold: [...hold] });
			await withSurface(surface, s, async () => {
				await typeTopic("orbits");
				await withStartDeadline(async (pass) => {
					await pass(4999);
					assert.equal(s.creations.length, 0);
					assert.equal(starting(), true);
					await pass(1);
					assert.deepEqual(s.creations, [body]);
					assert.equal(q('[data-testid="setup-dialog"]'), null);
					assert.equal(q('[data-testid="model-menu"]'), null);
				});
			});
		});
	}

	it(`${surface}: a start aborted during the wait creates nothing when the deadline passes`, async () => {
		const s = server({ hold: ["models"] });
		await withSurface(surface, s, async (_storage, unmount) => {
			await typeTopic("orbits");
			await withStartDeadline(async (pass) => {
				await pass(1000);
				await unmount();
				await pass(4000);
				assert.equal(s.creations.length, 0);
			});
		});
	});
}

for (const surface of ["home", "new teach"] as const) {
	for (const [name, before] of [
		["setup saved", { unset: true }],
		["Strong model replaced", { strong: "gone" }],
	] as const) {
		it(`${surface}: ${name} with a refresh still pending at the deadline starts, without judging the old catalog`, async () => {
			const s = server();
			Object.assign(s.state, before);
			await withSurface(surface, s, async () => {
				await typeTopic("orbits");
				Object.assign(s.state, { unset: false, strong: "m" });
				s.hold("models");
				await act(async () => { notifySettingsSaved("models"); await tick(); });
				await withStartDeadline(async (pass) => {
					await pass(5000);
					assert.equal(s.creations.length, 1);
					assert.equal(q('[data-testid="setup-dialog"]'), null);
					assert.equal(q('[data-testid="model-menu"]'), null);
				});
			});
		});
	}

	for (const pick of [undefined, "productive-failure"]) {
		it(`${surface}: the last used style still unread at the deadline sends ${pick ? "the clicked style" : "no style"}`, async () => {
			const s = server({ hold: ["settings"] });
			await withSurface(surface, s, async () => {
				if (pick) await click(tid(`teaching-style-${pick}`));
				await typeTopic("orbits");
				await withStartDeadline(async (pass) => {
					await pass(5000);
					assert.deepEqual(s.creations, [{ title: "orbits", ...(pick ? { styleId: pick } : {}) }]);
				});
			});
		});
	}
}

it("new practice: does not wait for the teaching styles", async () => {
	const s = server({ hold: ["styles", "settings"] });
	await withSurface("new practice", s, async () => {
		await typeTopic("orbits");
		await submit();
		assert.deepEqual(s.creations, [{ title: "orbits", kind: "practice" }]);
	});
});

it("home: Practice does not wait for the teaching styles", async () => {
	const s = server({ hold: ["styles", "settings"] });
	await withSurface("home", s, async () => {
		await click(tid("home-mode-practice"));
		await typeTopic("orbits");
		await submit();
		assert.deepEqual(s.creations, [{ title: "orbits", kind: "practice" }]);
	});
});

for (const strictMode of [false, true]) {
	it(`home: the style reads settle across Teach, Practice, Teach${strictMode ? " under StrictMode" : ""}`, async () => {
		const s = server({ hold: ["styles", "settings"] });
		await withSurface("home", s, async () => {
			await click(tid("home-mode-practice"));
			await click(tid("home-mode-teach"));
			await typeTopic("orbits");
			await submit();
			assert.equal(s.creations.length, 0);
			await s.open("styles", "settings");
			assert.deepEqual(s.creations, [{ title: "orbits", styleId: "guided-lesson" }]);
		}, strictMode);
	});
}
