import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";

import { ArchiveView, ChatFolderTree, TREE_CHAT_OFFSET, chatPaddingLeft, folderPaddingLeft } from "../components/chat-folder-tree.tsx";
import { SessionsSidebar, SidebarProvider } from "../components/sidebar.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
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
		<>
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
				onNewSessionInFolder={(id) => log.push(`new:${id}`)}
				onFolderContextMenu={(_e, f) => log.push(`menu:${f.id}`)}
				onRenameFolder={(id) => setRenamingFolderId(id)}
				onRenameChat={(id) => setRenamingId(id)}
				renamingFolderId={renamingFolderId}
				onCommitFolderRename={() => setRenamingFolderId(null)}
				onCancelFolderRename={() => setRenamingFolderId(null)}
				renamingId={renamingId}
				onCommitRename={() => setRenamingId(null)}
				onCancelRename={() => setRenamingId(null)}
			/>
			<div data-testid="harness-expanded" data-expanded={expanded.has(folder.id) ? "true" : "false"} />
		</>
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
	const keyDown = async (el: Element, key: string) => {
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: key });
			el.dispatchEvent(event);
		});
	};
	const folderRow = () => doc.querySelector('[data-testid="folder-row-f1"]') as HTMLElement;
	const isOpen = () => doc.querySelector('[data-testid="harness-expanded"]')?.getAttribute("data-expanded") === "true";
	return {
		doc,
		log,
		folderRow,
		isOpen,
		click,
		dblclick,
		keyDown,
		cleanup: async () => {
			await act(async () => root.unmount());
			restore();
		},
	};
}

describe("Sidebar folder row: click, keyboard and double-click", () => {
	it("renders no chevron toggle button and exposes a named button role with expansion", async () => {
		const ui = await mount(false);
		try {
			assert.equal(ui.doc.querySelectorAll('[data-testid^="folder-toggle-"]').length, 0);
			assert.equal(ui.folderRow().getAttribute("role"), "button");
			assert.equal(ui.folderRow().getAttribute("aria-label"), "Folder Study Folder");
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

	it("a click with detail 0 (element.click, assistive activation) toggles and selects", async () => {
		const ui = await mount(false);
		try {
			await ui.click(ui.folderRow(), 0);
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "true");
			assert.deepEqual(ui.log, ["toggle:f1", "select:f1"]);
		} finally {
			await ui.cleanup();
		}
	});

	it("Enter on the focused folder row flips aria-expanded and selects", async () => {
		const ui = await mount(false);
		try {
			await ui.keyDown(ui.folderRow(), "Enter");
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "true");
			assert.deepEqual(ui.log, ["toggle:f1", "select:f1"]);
		} finally {
			await ui.cleanup();
		}
	});

	it("Enter on the focused new-session or options button does not toggle the folder", async () => {
		const ui = await mount(false);
		try {
			const newSession = ui.doc.querySelector('[data-testid="new-session-folder-f1"]') as HTMLElement;
			const options = ui.doc.querySelector('[data-testid="folder-options-f1"]') as HTMLElement;
			await ui.keyDown(newSession, "Enter");
			await ui.keyDown(options, "Enter");
			assert.equal(ui.folderRow().getAttribute("aria-expanded"), "false");
			assert.deepEqual(ui.log, []);
		} finally {
			await ui.cleanup();
		}
	});

	for (const initiallyOpen of [false, true]) {
		it(`double-click keeps the open state (started ${initiallyOpen ? "open" : "closed"}) and starts rename`, async () => {
			const ui = await mount(initiallyOpen);
			try {
				const initial = ui.isOpen();
				await ui.click(ui.folderRow(), 1);
				await ui.click(ui.folderRow(), 2);
				await ui.dblclick(ui.folderRow());

				assert.equal(ui.isOpen(), initial);
				assert.equal(ui.doc.querySelector('[data-testid="folder-rename-input-f1"]') !== null, true);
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
				const icon = `[data-testid="folder-rename-icon-f1"]`;
				assert.equal(ui.doc.querySelector(`${icon} .lucide-folder-open`) !== null, initiallyOpen);
				assert.equal(ui.doc.querySelector(`${icon} .lucide-folder`) !== null, !initiallyOpen);
			} finally {
				await ui.cleanup();
			}
		});
	}

	it("a '+' click followed by a row click and double-click leaves the open state unchanged", async () => {
		const ui = await mount(false);
		try {
			const newSession = ui.doc.querySelector('[data-testid="new-session-folder-f1"]') as HTMLElement;
			await ui.click(newSession, 1);
			await ui.click(ui.folderRow(), 2);
			await ui.dblclick(ui.folderRow());

			assert.equal(ui.isOpen(), false);
			assert.deepEqual(ui.log, ["new:f1"]);
			assert.equal(ui.doc.querySelector('[data-testid="folder-rename-input-f1"]') !== null, true);
		} finally {
			await ui.cleanup();
		}
	});

	it("a late dblclick after a row click leaves the open state unchanged, whatever the time between clicks", async () => {
		const ui = await mount(false);
		try {
			await ui.click(ui.folderRow(), 1);
			await new Promise((resolve) => setTimeout(resolve, 600));
			await ui.click(ui.folderRow(), 2);
			await ui.dblclick(ui.folderRow());

			assert.equal(ui.isOpen(), false);
			assert.equal(ui.doc.querySelector('[data-testid="folder-rename-input-f1"]') !== null, true);
		} finally {
			await ui.cleanup();
		}
	});

	it("double-click on a chat row starts its inline rename and navigates exactly once", async () => {
		const ui = await mount(true);
		try {
			const chatRow = ui.doc.querySelector('[data-session-id="chat-a"]') as HTMLElement;
			await ui.click(chatRow, 1);
			await ui.click(chatRow, 2);
			await ui.dblclick(chatRow);

			assert.deepEqual(ui.log.filter((entry) => entry.startsWith("open:")), ["open:chat-a"]);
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

	it("a double-click on the archive row toggles it once", async () => {
		const { dom, restore } = setupDom();
		const log: string[] = [];
		const root = createRoot(dom.window.document.getElementById("root")!);
		const doc = dom.window.document;
		const row = () => doc.querySelector('[data-testid="archive-folder-f1"] [role="button"]') as HTMLElement;
		const click = async (detail: number) => {
			await act(async () => {
				row().dispatchEvent(new dom.window.CustomEvent("click", { bubbles: true, detail }));
			});
		};
		try {
			await act(async () => {
				root.render(<ArchiveHarness log={log} />);
			});
			await click(1);
			await click(2);
			assert.equal(row().getAttribute("aria-expanded"), "true");
			assert.deepEqual(log, ["toggle:f1"]);
		} finally {
			await act(async () => root.unmount());
			restore();
		}
	});

	it("Enter toggles the archive row, and ArrowLeft/ArrowRight open and close it", async () => {
		const { dom, restore } = setupDom();
		const log: string[] = [];
		const root = createRoot(dom.window.document.getElementById("root")!);
		const doc = dom.window.document;
		const row = () => doc.querySelector('[data-testid="archive-folder-f1"] [role="button"]') as HTMLElement;
		const keyDown = async (key: string) => {
			await act(async () => {
				const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
				Object.defineProperty(event, "key", { value: key });
				row().dispatchEvent(event);
			});
		};
		try {
			await act(async () => {
				root.render(<ArchiveHarness log={log} />);
			});
			await keyDown("Enter");
			assert.equal(row().getAttribute("aria-expanded"), "true");
			await keyDown("ArrowLeft");
			assert.equal(row().getAttribute("aria-expanded"), "false");
			await keyDown("ArrowRight");
			assert.equal(row().getAttribute("aria-expanded"), "true");
			assert.deepEqual(log, ["toggle:f1", "toggle:f1", "toggle:f1"]);
		} finally {
			await act(async () => root.unmount());
			restore();
		}
	});
});

const archivedRoot: ChatFolder = { id: "f_root", name: "Archived Root", parentId: null, createdAt: "2026-11-01T00:00:00Z", archivedAt: "2026-11-02T00:00:00Z", order: 0 };
const archivedChild: ChatFolder = { id: "f_child", name: "Archived Child", parentId: "f_root", createdAt: "2026-11-01T00:00:00Z", archivedAt: "2026-11-02T00:00:00Z", order: 0 };

async function mountArchiveSidebar() {
	const { dom, restore } = setupDom();
	const g = globalThis as Record<string, unknown>;
	const originals = {
		localStorage: g.localStorage,
		CustomEvent: g.CustomEvent,
		IntersectionObserver: g.IntersectionObserver,
		requestIdleCallback: g.requestIdleCallback,
		cancelIdleCallback: g.cancelIdleCallback,
	};
	Object.assign(globalThis, {
		// The sidebar dispatches window events with the global CustomEvent; linkedom needs its own class.
		CustomEvent: dom.window.CustomEvent,
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		IntersectionObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		requestIdleCallback: (cb: () => void) => setTimeout(cb, 0),
		cancelIdleCallback: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	});
	const pushed: string[] = [];
	const router = {
		bfcacheId: "test",
		push: (url: string) => {
			pushed.push(url);
		},
		replace() {},
		refresh() {},
		back() {},
		forward() {},
		prefetch() {},
	};
	const root = createRoot(dom.window.document.getElementById("root")!);
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value="/archive">
						<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
							<SettingsDialogProvider>
								<SidebarProvider>
									<SessionsSidebar
										initialChats={[]}
										initialFolders={[]}
										initialArchivedFolders={[archivedRoot, archivedChild]}
										initialArchivedChats={[]}
										initialExpandedFolderIds={new Set()}
									/>
								</SidebarProvider>
							</SettingsDialogProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>
			</InteractionLayersProvider>,
		);
	});
	const doc = dom.window.document;
	const rowOf = (id: string) => doc.querySelector(`[data-testid="sidebar-archive-folder-${id}"] [role="button"]`) as HTMLElement;
	const click = async (el: Element, detail: number) => {
		await act(async () => {
			el.dispatchEvent(new dom.window.CustomEvent("click", { bubbles: true, detail }));
		});
	};
	const keyDown = async (el: Element, key: string) => {
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: key });
			el.dispatchEvent(event);
		});
	};
	return {
		doc,
		pushed,
		rowOf,
		click,
		keyDown,
		cleanup: async () => {
			await act(async () => root.unmount());
			restore();
			Object.assign(globalThis, originals);
		},
	};
}

describe("/archive sidebar folder rows", () => {
	it("have no chevron, and a click filters and toggles a folder with subfolders", async () => {
		const ui = await mountArchiveSidebar();
		try {
			assert.equal(ui.doc.querySelectorAll('[data-testid^="sidebar-archive-folder-toggle-"]').length, 0);
			assert.equal(ui.rowOf("f_root").getAttribute("aria-expanded"), "false");
			assert.equal(ui.doc.querySelector('[data-testid="sidebar-archive-folder-f_child"]'), null);

			await ui.click(ui.rowOf("f_root"), 1);
			assert.equal(ui.rowOf("f_root").getAttribute("aria-expanded"), "true");
			assert.notEqual(ui.doc.querySelector('[data-testid="sidebar-archive-folder-f_child"]'), null);
			assert.deepEqual(ui.pushed, ["/archive?folder=f_root"]);
		} finally {
			await ui.cleanup();
		}
	});

	it("Enter on a folder with subfolders filters and toggles it", async () => {
		const ui = await mountArchiveSidebar();
		try {
			await ui.keyDown(ui.rowOf("f_root"), "Enter");
			assert.equal(ui.rowOf("f_root").getAttribute("aria-expanded"), "true");
			assert.deepEqual(ui.pushed, ["/archive?folder=f_root"]);
		} finally {
			await ui.cleanup();
		}
	});

	it("a double-click on a folder with subfolders filters and toggles once", async () => {
		const ui = await mountArchiveSidebar();
		try {
			await ui.click(ui.rowOf("f_root"), 1);
			await ui.click(ui.rowOf("f_root"), 2);
			assert.equal(ui.rowOf("f_root").getAttribute("aria-expanded"), "true");
			assert.deepEqual(ui.pushed, ["/archive?folder=f_root"]);
		} finally {
			await ui.cleanup();
		}
	});

	it("a folder without subfolders filters on click and has no expansion state", async () => {
		const ui = await mountArchiveSidebar();
		try {
			await ui.click(ui.rowOf("f_root"), 1);
			await ui.click(ui.rowOf("f_child"), 1);
			assert.equal(ui.rowOf("f_child").getAttribute("aria-expanded"), null);
			assert.deepEqual(ui.pushed, ["/archive?folder=f_root", "/archive?folder=f_child"]);
		} finally {
			await ui.cleanup();
		}
	});
});

describe("Chat folder row alignment", () => {
	it("nested folder icons and chat text start at the parent folder name offset", async () => {
		const nameOffset = TREE_CHAT_OFFSET;
		assert.equal(folderPaddingLeft(1), folderPaddingLeft(0) + nameOffset);
		assert.equal(folderPaddingLeft(2), folderPaddingLeft(1) + nameOffset);
		assert.equal(chatPaddingLeft(0), folderPaddingLeft(0) + nameOffset);
		assert.equal(chatPaddingLeft(2), folderPaddingLeft(2) + nameOffset);
	});
});

it("ends guides at filtered children and keeps search expansion out of the main tree", async () => {
	const { dom, restore } = setupDom();
	const root = createRoot(dom.window.document.getElementById("root")!);
	const nested = { ...folder, id: "nested", parentId: folder.id };
	const later = { ...folder, id: "later", parentId: folder.id, order: 1 };
	const matching = { ...chat, folderId: nested.id };
	const unseen = { ...chat, id: "unseen", title: "Other", folderId: later.id };
	const persistentToggles: string[] = [];
	const render = async (query: string) => {
		await act(async () => root.render(
			<ChatFolderTree
				folders={[folder, nested, later]}
				items={[matching, unseen]}
				activeChatId={matching.id}
				expandedFolderIds={new Set([nested.id])}
				onToggleFolder={(id) => persistentToggles.push(id)}
				onSelectChat={() => {}}
				isSearchActive={Boolean(query)}
				searchQuery={query}
			/>,
		));
	};
	const findRow = (id: string) => dom.document.querySelector(`[data-folder-id="${id}"]`);
	const folderExpanded = (id: string) => findRow(id)?.getAttribute("aria-expanded");

	try {
		await render("Chat A");
		assert.equal(folderExpanded(folder.id), "true");
		assert.equal(folderExpanded(nested.id), "true");
		assert.equal(findRow(later.id) === null, true);
		assert.equal(findRow(nested.id)?.querySelector('[data-outline-guide="elbow"]')?.getAttribute("data-outline-active"), "true");

		await act(async () => {
			findRow(nested.id)?.dispatchEvent(new dom.window.CustomEvent("click", { bubbles: true }));
		});
		assert.equal(folderExpanded(nested.id), "false");
		assert.deepEqual(persistentToggles, []);

		await render("");
		assert.equal(folderExpanded(folder.id), "false");
		await render("Chat A");
		assert.equal(folderExpanded(nested.id), "true");
	} finally {
		await act(async () => root.unmount());
		restore();
	}
});
