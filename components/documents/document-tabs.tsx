"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { FileCode2Icon, FileTextIcon, FileType2Icon, NotebookTextIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const DocumentReader = dynamic(() => import("./document-reader"), { ssr: false });

const formats = {
	pdf: { label: "PDF", Icon: FileType2Icon },
	md: { label: "Markdown", Icon: NotebookTextIcon },
	txt: { label: "Text", Icon: FileTextIcon },
	tex: { label: "LaTeX", Icon: FileCode2Icon },
	unknown: { label: "File", Icon: FileTextIcon },
};

export type DocumentFormat = keyof typeof formats;
export type LocalDocument = { id: string; path: string; file: File; format: DocumentFormat };

function getFormat(name: string): DocumentFormat {
	const dot = name.lastIndexOf(".");
	const extension = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
	switch (extension) {
		case "markdown": return "md";
		case "pdf":
		case "md":
		case "txt":
		case "tex": return extension;
		default: return "unknown";
	}
}

type Tabs = {
	documents: LocalDocument[];
	activeId: string | undefined;
	pick: () => void;
	activate: (id: string) => void;
	close: (id: string) => void;
	showRoute: () => void;
};

const DocumentTabsContext = createContext<Tabs>({
	documents: [], activeId: undefined, pick() {}, activate() {}, close() {}, showRoute() {},
});

export function useDocumentTabs() {
	return useContext(DocumentTabsContext);
}

export function DocumentTabsProvider({ children }: { children: ReactNode }) {
	const picker = useRef<HTMLInputElement>(null);
	const pathname = usePathname();
	const search = useSearchParams();
	const route = `${pathname}?${search}`;
	const [tabs, setTabs] = useState<{ route: string; documents: LocalDocument[]; history: string[] }>({
		route, documents: [], history: [],
	});
	if (tabs.route !== route) setTabs({ ...tabs, route, history: [] });

	function open(file: File) {
		const path = window.lh?.getPathForFile?.(file) || file.webkitRelativePath;
		const id = path || JSON.stringify([file.name, file.size, file.lastModified]);
		setTabs((current) => ({
			...current,
			documents: current.documents.some((item) => item.id === id)
				? current.documents
				: [...current.documents, { id, path, file, format: getFormat(file.name) }],
			history: [...current.history.filter((item) => item !== id), id],
		}));
	}

	const actions: Tabs = {
		documents: tabs.documents,
		activeId: tabs.history.at(-1),
		pick: () => picker.current?.click(),
		activate: (id) => setTabs((current) => ({
			...current, history: [...current.history.filter((item) => item !== id), id],
		})),
		close: (id) => setTabs((current) => ({
			...current,
			documents: current.documents.filter((item) => item.id !== id),
			history: current.history.filter((item) => item !== id),
		})),
		showRoute: () => setTabs((current) => current.history.length ? { ...current, history: [] } : current),
	};

	return (
		<DocumentTabsContext.Provider value={actions}>
			<input
				ref={picker}
				type="file"
				hidden
				aria-label="Open file"
				accept=".pdf,.md,.markdown,.txt,.tex"
				onChange={(event) => {
					const file = event.currentTarget.files?.[0];
					event.currentTarget.value = "";
					if (file) open(file);
				}}
			/>
			{children}
		</DocumentTabsContext.Provider>
	);
}

export function DocumentTabRows({ onActivate }: { onActivate: () => void }) {
	const tabs = useDocumentTabs();
	return tabs.documents.map(({ id, path, file, format }) => {
		const { label, Icon } = formats[format];
		const active = id === tabs.activeId;
		return (
			<div key={id} data-document-row="" className={cn(
				"group mb-0.5 flex min-w-0 items-center rounded-lg hover:bg-muted/40",
				active && "bg-accent text-foreground",
			)}>
				<button
					type="button"
					title={path || file.name}
					aria-current={active ? "page" : undefined}
					onClick={() => { tabs.activate(id); onActivate(); }}
					className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-1.5 pl-2.5 pr-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
				>
					<Icon className="size-4 shrink-0 text-muted-foreground" aria-label={label} />
					<span className="min-w-0 truncate font-prose text-sm">{file.name}</span>
				</button>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="mr-1 text-muted-foreground"
					aria-label={`Close ${file.name}`}
					title={`Close ${file.name}`}
					onClick={(event) => {
						const row = event.currentTarget.closest("[data-document-row]");
						const neighbor = row?.nextElementSibling?.matches("[data-document-row]")
							? row.nextElementSibling
							: row?.previousElementSibling;
						const fallback = neighbor?.querySelector("button") ?? document.querySelector<HTMLElement>('[data-testid="new-menu-trigger"]');
						fallback?.focus();
						tabs.close(id);
					}}
				>
					<XIcon />
				</Button>
			</div>
		);
	});
}

export function DocumentPanes({ sidebarToggle }: { sidebarToggle: ReactNode }) {
	const tabs = useDocumentTabs();
	return tabs.documents.map((item) => (
		<div key={item.id} data-document-pane="" hidden={tabs.activeId !== item.id} className="absolute inset-0 z-10 bg-background">
			<DocumentReader
				item={item}
				active={tabs.activeId === item.id}
				onClose={() => {
					document.querySelector<HTMLElement>('[data-testid="new-menu-trigger"]')?.focus();
					tabs.close(item.id);
				}}
				onPick={tabs.pick}
				sidebarToggle={sidebarToggle}
			/>
		</div>
	));
}
