import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

import { ArchiveView, ChatFolderTree } from "../components/chat-folder-tree.tsx";
import type { ChatDirectoryItem, ChatFolder } from "../src/core/index.ts";

const folder: ChatFolder = {
	id: "f1",
	name: "Study Folder",
	parentId: null,
	createdAt: "2026-11-01T00:00:00Z",
	order: 0,
};

const chat: ChatDirectoryItem = {
	id: "chat-a",
	title: "Chat A",
	kind: "teach",
	createdAt: "2026-11-01T10:00:00Z",
	updatedAt: "2026-11-01T10:00:00Z",
	folderId: "f1",
	order: 0,
};

function setupDom() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	// linkedom has no text selection; rename inputs call select() on mount.
	dom.window.HTMLInputElement.prototype.select = () => {};
	const g = globalThis as Record<string, unknown>;
	const original = {
		window: g.window,
		document: g.document,
		HTMLElement: g.HTMLElement,
		Element: g.Element,
		Node: g.Node,
		IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
		requestAnimationFrame: g.requestAnimationFrame,
		cancelAnimationFrame: g.cancelAnimationFrame,
	};
	Object.assign(globalThis, {
		window: dom.window,
		self: dom.window,
		document: dom.window.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0),
		cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	});
	return {
		dom,
		restore: () => Object.assign(globalThis, original),
	};
}

function Harness({ initiallyOpen, log }: { initiallyOpen: boolean; log: string[] }) {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(
		() => new Set(initiallyOpen ? [folder.id] : []),
	);
	const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	return (
		<ChatFolderTree
			folders={[folder]}
			items={[chat]}
			chats={[chat]}
			activeChatId={null}
			activeWorkspaceId={null}
			expandedFolderIds={expanded}
			onToggleFolder={(id) => {
				log.push(`toggle:${id}`);
				setExpanded((prev) => {
					const next = new Set(prev);
					if (next.has(id)) next.delete(id);
					else next.add(id);
					return next;
				});
			}}
			onSelectChat={(id) => log.push(`open:${id}`)}
			onSelectFolder={(id) => log.push(`select:${id}`)}
			onRenameFolder={(id) => setRenamingFolderId(id)}
			onRenameChat={(id) => setRenamingId(id)}
			renamingFolderId={renamingFolderId}
			onCommitFolderRename={() => setRenamingFolderId(null)}
			onCancelFolderRename={() => setRenamingFolderId(null)}
			renamingId={renamingId}
			onCommitRename={() => setRenamingId(null)}
			onCancelRename={() => setRenamingId(null)}
		/>
	);
}

async function mount(initiallyOpen: boolean) {
	const { dom, restore } = setupDom();
	const log: string[] = [];
	const root = createRoot(dom.window.document.getElementById("root")!);
	await act(async () => {
		root.render(<Harness initiallyOpen={initiallyOpen} log={log} />);
	});
	const doc = dom.window.document;
	const click = async (el: Element, detail: number) => {
		await act(async () => {
			el.dispatchEvent(new dom.window.CustomEvent("click", { bubbles: true, detail }));
		});
	};
	const dblclick = async (el: Element) => {
		await act(async () => {
			el.dispatchEvent(new dom.window.CustomEvent("dblclick", { bubbles: true, detail: 2 }));
		});
	};
	const folderRow = () => doc.querySelector('[data-testid="folder-row-f1"]') as HTMLElement;
	return {
		doc,
		log,
		folderRow,
		click,
		dblclick,
		cleanup: async () => {
			await act(async () => root.unmount());
			restore();
		},
	};
}

describe("Sidebar folder row: click, keyboard and double-click", () => {
	it("renders no chevron toggle button and exposes expansion on the row", async () => {
		const ui = await mount(false);
		try {
			assert.equal(ui.doc.querySelectorAll('[data-testid^="folder-toggle-"]').length, 0);
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "false");
		} finally {
			await ui.cleanup();
		}
	});

	it("a single click toggles the folder open and selects it", async () => {
		const ui = await mount(false);
		try {
			await ui.click(ui.folderRow(), 1);
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "true");
			assert.deepEqual(ui.log, ["toggle:f1", "select:f1"]);

			await ui.click(ui.folderRow(), 1);
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "false");
		} finally {
			await ui.cleanup();
		}
	});

	for (const initiallyOpen of [false, true]) {
		it(`double-click keeps the open state (started ${initiallyOpen ? "open" : "closed"}) and starts rename`, async () => {
			const ui = await mount(initiallyOpen);
			try {
				const before = ui.folderRow().getAttribute("aria-expanded");
				await ui.click(ui.folderRow(), 1);
				await ui.click(ui.folderRow(), 2);
				await ui.dblclick(ui.folderRow());

				assert.equal(ui.doc.querySelector('[data-testid="folder-rename-input-f1"]') !== null, true);
				assert.equal(ui.log.filter((entry) => entry.startsWith("toggle:")).length, 2);
				assert.equal(before, initiallyOpen ? "true" : "false");
			} finally {
				await ui.cleanup();
			}
		});
	}

	for (const initiallyOpen of [false, true]) {
		it(`inline folder rename shows the ${initiallyOpen ? "open" : "closed"} icon for a ${initiallyOpen ? "expanded" : "collapsed"} folder`, async () => {
			const ui = await mount(initiallyOpen);
			try {
				await ui.click(ui.folderRow(), 1);
				await ui.click(ui.folderRow(), 2);
				await ui.dblclick(ui.folderRow());
				const icon =`[data-testid="folder-rename-icon-f1"]`;
				assert.equal(ui.doc.querySelector(`${icon} .lucide-folder-open`) !== null, initiallyOpen);
				assert.equal(ui.doc.querySelector(`${icon} .lucide-folder`) !== null, !initiallyOpen);
			} finally {
				await ui.cleanup();
			}
		});
	}

	it("double-click on a chat row starts its inline rename and single click still opens it", async () => {
		const ui = await mount(true);
		try {
			const chatRow = ui.doc.querySelector('[data-session-id="chat-a"]') as HTMLElement;
			await ui.click(chatRow, 1);
			assert.deepEqual(ui.log.filter((entry) => entry.startsWith("open:")), ["open:chat-a"]);

			await ui.dblclick(chatRow);
			assert.equal(ui.doc.querySelector('[data-testid="session-rename-input"]') !== null, true);
		} finally {
			await ui.cleanup();
		}
	});
});

function ArchiveHarness({ log }: { log: string[] }) {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	return (
		<ArchiveView
			folders={[folder]}
			chats={[chat]}
			activeChatId={null}
			onClose={() => log.push("close")}
			onSelectChat={(id) => log.push(`open:${id}`)}
			expandedFolderIds={expanded}
			onToggleFolder={(id) => {
				log.push(`toggle:${id}`);
				setExpanded((prev) => {
					const next = new Set(prev);
					if (next.has(id)) next.delete(id);
					else next.add(id);
					return next;
				});
			}}
		/>
	);
}

describe("Archive folder row matches the sidebar folder row", () => {
	it("a single click on the row toggles it, with no separate toggle button", async () => {
		const { dom, restore } = setupDom();
		const log: string[] = [];
		const root = createRoot(dom.window.document.getElementById("root")!);
		const doc = dom.window.document;
		const row = () => doc.querySelector('[data-testid="archive-folder-f1"] [aria-expanded]') as HTMLElement;
		const click = async (el: Element) => {
			await act(async () => {
				el.dispatchEvent(new dom.window.CustomEvent("click", { bubbles: true, detail: 1 }));
			});
		};
		try {
			await act(async () => {
				root.render(<ArchiveHarness log={log} />);
			});
			assert.equal(doc.querySelectorAll('[data-testid^="folder-toggle-"]').length, 0);
			assert.equal(row().getAttribute("aria-expanded"), "false");
			assert.equal(doc.querySelector('[data-testid="archive-folder-f1"] .lucide-folder-open'), null);

			await click(row());
			assert.equal(row().getAttribute("aria-expanded"), "true");
			assert.notEqual(doc.querySelector('[data-testid="archive-folder-f1"] .lucide-folder-open'), null);
			assert.deepEqual(log, ["toggle:f1"]);
		} finally {
			await act(async () => root.unmount());
			restore();
		}
	});
});
