import React, { act, Profiler } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import GlassRefraction from "../components/glass-refraction.tsx";

interface MockMutationObserverInstance {
	callback: MutationCallback;
	target: Node | null;
	observe: (target: Node, options?: MutationObserverInit) => void;
	disconnect: () => void;
	takeRecords: () => MutationRecord[];
}

interface MockResizeObserverInstance {
	callback: ResizeObserverCallback;
	observed: Set<Element>;
	observe: (target: Element) => void;
	unobserve: (target: Element) => void;
	disconnect: () => void;
}

function makeMutationRecord(partial: Partial<MutationRecord> & { type: MutationRecordType; target: Node }): MutationRecord {
	const emptyList = [] as unknown as NodeList;
	return {
		addedNodes: emptyList,
		attributeName: null,
		attributeNamespace: null,
		nextSibling: null,
		oldValue: null,
		previousSibling: null,
		removedNodes: emptyList,
		...partial,
	};
}

describe("GlassRefraction component performance guards", () => {
	let prevWindow: unknown;
	let prevDocument: unknown;
	let prevNavigator: unknown;
	let prevGetComputedStyle: unknown;
	let prevMutationObserver: unknown;
	let prevResizeObserver: unknown;
	let prevRAF: unknown;
	let prevCancelRAF: unknown;
	let prevImageData: unknown;
	let prevActEnv: unknown;

	let doc: Document;
	let root: Root;
	let host: HTMLElement;
	let mutationObservers: MockMutationObserverInstance[];
	let resizeObservers: MockResizeObserverInstance[];
	let rafQueue: Map<number, FrameRequestCallback>;
	let nextRafId: number;

	const flushRaf = () => {
		const pending = [...rafQueue.entries()];
		rafQueue.clear();
		for (const [, cb] of pending) cb(0);
	};

	const setElementSize = (el: HTMLElement, width: number, height: number) => {
		Object.defineProperty(el, "offsetWidth", { configurable: true, get: () => width });
		Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height });
	};

	beforeEach(() => {
		const g = globalThis as Record<string, unknown>;
		prevWindow = g.window;
		prevDocument = g.document;
		prevNavigator = g.navigator;
		prevGetComputedStyle = g.getComputedStyle;
		prevMutationObserver = g.MutationObserver;
		prevResizeObserver = g.ResizeObserver;
		prevRAF = g.requestAnimationFrame;
		prevCancelRAF = g.cancelAnimationFrame;
		prevImageData = g.ImageData;
		prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

		const dom = parseHTML("<!doctype html><html data-style='glass'><body><div id='root'></div></body></html>");
		doc = dom.document as unknown as Document;

		// linkedom's HTMLDocument.createElement("canvas") has no getContext; stub it cleanly
		const origCreateElement = doc.createElement.bind(doc);
		doc.createElement = ((tagName: string, options?: ElementCreationOptions) => {
			const el = origCreateElement(tagName, options);
			if (tagName.toLowerCase() === "canvas") {
				(el as unknown as { getContext: () => { putImageData: () => void }; toDataURL: () => string }).getContext = () => ({
					putImageData: () => {},
				});
				(el as unknown as { toDataURL: () => string }).toDataURL = () => "data:image/png;base64,stub";
			}
			return el;
		}) as Document["createElement"];

		mutationObservers = [];
		resizeObservers = [];
		rafQueue = new Map();
		nextRafId = 1;

		class MockMutationObserver implements MockMutationObserverInstance {
			callback: MutationCallback;
			target: Node | null = null;
			constructor(callback: MutationCallback) {
				this.callback = callback;
				mutationObservers.push(this);
			}
			observe(target: Node) {
				this.target = target;
			}
			disconnect() {
				this.target = null;
			}
			takeRecords() {
				return [];
			}
		}

		class MockResizeObserver implements MockResizeObserverInstance {
			callback: ResizeObserverCallback;
			observed = new Set<Element>();
			constructor(callback: ResizeObserverCallback) {
				this.callback = callback;
				resizeObservers.push(this);
			}
			observe(target: Element) {
				this.observed.add(target);
			}
			unobserve(target: Element) {
				this.observed.delete(target);
			}
			disconnect() {
				this.observed.clear();
			}
		}

		g.window = dom.window;
		g.document = doc;
		Object.defineProperty(g, "navigator", {
			configurable: true,
			value: { userAgentData: { brands: [{ brand: "Chromium" }] } },
		});
		g.getComputedStyle = () => ({ borderTopLeftRadius: "16px" });
		g.MutationObserver = MockMutationObserver;
		g.ResizeObserver = MockResizeObserver;
		g.requestAnimationFrame = (cb: FrameRequestCallback) => {
			const id = nextRafId++;
			rafQueue.set(id, cb);
			return id;
		};
		g.cancelAnimationFrame = (id: number) => {
			rafQueue.delete(id);
		};
		g.ImageData = class {
			constructor(
				public data: Uint8ClampedArray,
				public width: number,
				public height: number,
			) {}
		};
		g.IS_REACT_ACT_ENVIRONMENT = true;

		host = doc.getElementById("root")!;
		root = createRoot(host);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		const g = globalThis as Record<string, unknown>;
		g.window = prevWindow;
		g.document = prevDocument;
		Object.defineProperty(g, "navigator", { configurable: true, value: prevNavigator });
		g.getComputedStyle = prevGetComputedStyle;
		g.MutationObserver = prevMutationObserver;
		g.ResizeObserver = prevResizeObserver;
		g.requestAnimationFrame = prevRAF;
		g.cancelAnimationFrame = prevCancelRAF;
		g.ImageData = prevImageData;
		g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
	});

	it("ignores non-glass DOM mutations during streaming without scheduling rescans", () => {
		let qsaCalls = 0;
		const origQsa = doc.querySelectorAll.bind(doc);
		doc.querySelectorAll = ((selectors: string) => {
			qsaCalls++;
			return origQsa(selectors);
		}) as Document["querySelectorAll"];

		act(() => {
			root.render(<GlassRefraction />);
		});
		act(() => {
			flushRaf();
		});
		qsaCalls = 0;
		assert.equal(rafQueue.size, 0);

		const bodyObserver = mutationObservers.find((o) => o.target === doc.body);
		assert.ok(bodyObserver, "body MutationObserver should be active under data-style='glass'");

		const textNode = doc.createTextNode("streaming token");
		const plainSpan = doc.createElement("span");
		plainSpan.textContent = "markdown text";
		const chatDiv = doc.createElement("div");
		chatDiv.className = "chat-message";

		act(() => {
			bodyObserver.callback(
				[
					makeMutationRecord({ type: "characterData", target: textNode }),
					makeMutationRecord({ type: "childList", target: chatDiv, addedNodes: [textNode] as unknown as NodeList }),
					makeMutationRecord({ type: "childList", target: chatDiv, addedNodes: [plainSpan] as unknown as NodeList }),
					makeMutationRecord({ type: "attributes", target: chatDiv, attributeName: "class" }),
				],
				bodyObserver as unknown as MutationObserver,
			);
		});

		assert.equal(rafQueue.size, 0, "irrelevant mutations must not schedule rAF");
		assert.equal(qsaCalls, 0, "irrelevant mutations must not querySelectorAll");

		// Now add a wrapper containing a glass surface
		const wrapper = doc.createElement("div");
		const glassChild = doc.createElement("div");
		glassChild.setAttribute("data-glass", "panel");
		wrapper.appendChild(glassChild);
		doc.body.appendChild(wrapper);

		act(() => {
			bodyObserver.callback(
				[makeMutationRecord({ type: "childList", target: doc.body, addedNodes: [wrapper] as unknown as NodeList })],
				bodyObserver as unknown as MutationObserver,
			);
		});
		assert.equal(rafQueue.size, 1, "added glass descendant must schedule rAF");
		act(() => {
			flushRaf();
		});
		assert.equal(qsaCalls, 1, "rescan runs querySelectorAll once");
		assert.ok(resizeObservers[0]?.observed.has(glassChild), "glass surface is observed");
	});

	it("catches class and data-glass toggles on glass surfaces and avoids redundant style writes", () => {
		const panel = doc.createElement("div");
		panel.setAttribute("data-glass", "panel");
		setElementSize(panel, 200, 80);
		doc.body.appendChild(panel);

		let setPropCalls = 0;
		let removePropCalls = 0;
		const styleProto = Object.getPrototypeOf(panel.style) as CSSStyleDeclaration;
		const origSetProp = styleProto.setProperty;
		const origRemoveProp = styleProto.removeProperty;
		styleProto.setProperty = function (this: CSSStyleDeclaration, prop: string, value: string, priority?: string) {
			if (this === panel.style && prop === "--lh-glass-lens") setPropCalls++;
			return origSetProp.call(this, prop, value, priority);
		};
		styleProto.removeProperty = function (this: CSSStyleDeclaration, prop: string) {
			if (this === panel.style && prop === "--lh-glass-lens") removePropCalls++;
			return origRemoveProp.call(this, prop);
		};

		try {
			let renderCount = 0;
			act(() => {
				root.render(
					<Profiler
						id="glass"
						onRender={() => {
							renderCount++;
						}}
					>
						<GlassRefraction />
					</Profiler>,
				);
			});
			act(() => {
				flushRaf();
			});

			const resizeObserver = resizeObservers[0];
			assert.ok(resizeObserver);
			const rendersBeforeResize = renderCount;

			act(() => {
				resizeObserver.callback([{ target: panel } as unknown as ResizeObserverEntry], resizeObserver as unknown as ResizeObserver);
				flushRaf();
			});

			assert.equal(setPropCalls, 1, "initial lens style is written once");
			assert.ok(panel.style.getPropertyValue("--lh-glass-lens").startsWith("url(#lh-glass-lens-"));
			const rendersAfterFirstLens = renderCount;
			assert.ok(rendersAfterFirstLens > rendersBeforeResize);

			// 1px resize snaps to the same glassLensKey -> publish() must bail out without re-render or style write
			setElementSize(panel, 201, 81);
			act(() => {
				resizeObserver.callback([{ target: panel } as unknown as ResizeObserverEntry], resizeObserver as unknown as ResizeObserver);
				flushRaf();
			});

			assert.equal(renderCount, rendersAfterFirstLens, "unchanged key must bail out of React re-render");
			assert.equal(setPropCalls, 1, "unchanged lens must not call setProperty again");

			// Add a second panel with a different size to force wanted/filters update; panel 1 must not be rewritten
			const panel2 = doc.createElement("div");
			panel2.className = "lh-surface-floating";
			setElementSize(panel2, 320, 120);
			doc.body.appendChild(panel2);

			const bodyObserver = mutationObservers.find((o) => o.target === doc.body)!;
			act(() => {
				bodyObserver.callback(
					[makeMutationRecord({ type: "childList", target: doc.body, addedNodes: [panel2] as unknown as NodeList })],
					bodyObserver as unknown as MutationObserver,
				);
				flushRaf();
			});
			act(() => {
				resizeObserver.callback([{ target: panel2 } as unknown as ResizeObserverEntry], resizeObserver as unknown as ResizeObserver);
				flushRaf();
			});

			assert.equal(setPropCalls, 1, "existing panel must not have setProperty called again when another panel updates");

			// Toggle data-glass off on panel 1 -> attribute mutation must clear --lh-glass-lens once
			panel.removeAttribute("data-glass");
			act(() => {
				bodyObserver.callback(
					[makeMutationRecord({ type: "attributes", target: panel, attributeName: "data-glass" })],
					bodyObserver as unknown as MutationObserver,
				);
				flushRaf();
			});

			assert.equal(removePropCalls, 1, "clearing lens calls removeProperty once");
			assert.equal(panel.style.getPropertyValue("--lh-glass-lens"), "");
			assert.equal(resizeObserver.observed.has(panel), false, "panel is unobserved once no longer a glass surface");
		} finally {
			styleProto.setProperty = origSetProp;
			styleProto.removeProperty = origRemoveProp;
		}
	});
});
