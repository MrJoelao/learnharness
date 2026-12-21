import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { useRefusalRecovery } from "../components/chat-refusal.ts";

type Props = Parameters<typeof useRefusalRecovery>[0];

let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

afterEach(async () => {
	await dispose?.();
	restore?.();
	dispose = undefined;
	restore = undefined;
});

test("a catalog that resolves while the record read is pending decides picker vs setup", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	const pickerOpens: Event[] = [];
	window.addEventListener("lh:kbd-open-model-picker", (e) => pickerOpens.push(e));
	let setupOpened = 0;
	let release!: () => void;
	const readRecord = (() => new Promise<void>((resolve) => { release = resolve; })) as unknown as Props["readRecord"];
	const error = new Error(JSON.stringify({ code: "provider_key_missing", error: `No Foo key is set — add one in Settings → Providers` }));
	const base = {
		error, chatId: "c", readRecord, clearError: () => {}, draftRef: { current: null }, textRef: { current: "" },
		applyText: () => {}, setSetupOpen: () => { setupOpened++; },
	};
	function Harness({ catalog }: { catalog: Props["catalog"] }) {
		useRefusalRecovery({ ...base, catalog });
		return null;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<Harness catalog={undefined} />); });
	const loaded = { providers: [{ keyPresent: true }] } as unknown as Props["catalog"];
	await act(async () => { root.render(<Harness catalog={loaded} />); });
	await act(async () => { release(); });
	assert.equal(pickerOpens.length, 1);
	assert.equal(setupOpened, 0);
});
