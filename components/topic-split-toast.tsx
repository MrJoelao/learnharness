"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { XIcon } from "lucide-react";

const TOAST_MS = 8000;

interface PendingToast {
	chatId: string;
	message: string;
}

let pendingToast: PendingToast | null = null;
const listeners = new Set<() => void>();

/** Queue a one-shot summary toast to display when navigating to the first created/added topic chat. */
export function announceTopicSplitToast(chatId: string, message: string): void {
	pendingToast = { chatId, message };
	for (const listener of listeners) listener();
}

export function formatTopicSplitToast({ mode, count, subject }: { mode: "create" | "add"; count: number; subject: string }): string {
	const noun = count === 1 ? "topic" : "topics";
	const cleanSubject = subject.trim();
	if (mode === "add") {
		return cleanSubject ? `Added ${count} ${noun} to “${cleanSubject}”.` : `Added ${count} ${noun}.`;
	}
	return cleanSubject ? `Created ${count} ${noun} in “${cleanSubject}”.` : `Created ${count} ${noun}.`;
}

export function TopicSplitToast() {
	const pathname = usePathname();
	const [toast, setToast] = useState<string | null>(null);

	useEffect(() => {
		const check = () => {
			if (!pendingToast || !pathname?.startsWith("/chat/")) return;
			const raw = pathname.slice("/chat/".length).split("/")[0] ?? "";
			let activeId = raw;
			try { activeId = decodeURIComponent(raw); } catch { /* keep raw */ }
			if (activeId !== pendingToast.chatId) return;
			const next = pendingToast.message;
			pendingToast = null;
			setToast(next);
		};
		check();
		listeners.add(check);
		return () => { listeners.delete(check); };
	}, [pathname]);

	useEffect(() => {
		if (!toast) return;
		const timer = setTimeout(() => setToast(null), TOAST_MS);
		return () => clearTimeout(timer);
	}, [toast]);

	if (!toast) return null;
	return (
		<div
			role="status"
			data-testid="topic-split-toast"
			className="fixed right-4 bottom-24 z-50 flex w-[min(28rem,calc(100vw-2rem))] items-start gap-2 rounded-lg border border-border lh-surface-raised px-3 py-2 text-sm text-foreground"
		>
			<span className="min-w-0 flex-1 break-words">{toast}</span>
			<button
				type="button"
				aria-label="Close"
				className="shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
				onClick={() => setToast(null)}
			>
				<XIcon aria-hidden="true" className="size-4" />
			</button>
		</div>
	);
}
