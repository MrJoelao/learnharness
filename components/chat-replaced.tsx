"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { XIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { fetchStudyDirectory, type StudyDirectory } from "@/components/study-group";
import { useSafeRouter } from "@/components/use-safe-router";
import { TopicSplitToast } from "@/components/topic-split-toast";

const TOAST_MS = 8000;

/** What the split created, told from the replacement chat. */
export function splitToast(directory: StudyDirectory, chatId: string): string | null {
	const chat = directory.items.find((item) => item.id === chatId);
	if (!chat) return null;
	const siblings = chat.studyGroupId ? directory.items.filter((item) => item.studyGroupId === chat.studyGroupId) : [chat];
	const subject = directory.folders.find((folder) => folder.id === chat.studyGroupId)?.name;
	if (siblings.length === 1 || !subject) return `Prepared the topic “${chat.title}”.`;
	return `Created ${siblings.length} topics in “${subject}”. Topics you haven't started cost nothing.`;
}

/** A preparation chat retired after its split: the learner who has it open (or was just
 *  redirected from it) lands on the first topic and is told what happened, once. A server
 *  redirect carries `?replaced=1` in place of the live event. */
export function ChatReplaced() {
	const router = useSafeRouter();
	const pathname = usePathname();
	const [toast, setToast] = useState<string | null>(null);
	const announced = useRef(new Set<string>());
	const announce = useCallback((chatId: string) => {
		if (announced.current.has(chatId)) return;
		announced.current.add(chatId);
		void fetchStudyDirectory().then((directory) => {
			if (directory) setToast(splitToast(directory, chatId));
		});
	}, []);
	useServerEvent("chat-replaced", ({ from, to }) => {
		if (pathname !== `/chat/${from}` && pathname !== `/chat/${to}`) return;
		if (pathname === `/chat/${from}`) router.replace(`/chat/${to}`);
		announce(to);
	});
	useEffect(() => {
		if (!pathname?.startsWith("/chat/")) return;
		const url = new URL(window.location.href);
		if (url.searchParams.get("replaced") !== "1") return;
		url.searchParams.delete("replaced");
		window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
		announce(pathname.slice("/chat/".length));
	}, [pathname, announce]);
	useEffect(() => {
		if (!toast) return;
		const timer = setTimeout(() => setToast(null), TOAST_MS);
		return () => clearTimeout(timer);
	}, [toast]);
	if (!toast) return <TopicSplitToast />;
	return (
		<>
		<div role="status" data-testid="chat-replaced-toast" className="fixed inset-x-4 top-28 z-50 mx-auto flex max-w-md items-start gap-2 rounded-lg border lh-surface-raised px-3 py-2 text-sm">
			<span className="min-w-0 flex-1 break-words">{toast}</span>
			<button type="button" aria-label="Chiudi" className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => setToast(null)}>
				<XIcon aria-hidden="true" className="size-4" />
			</button>
		</div>
		<TopicSplitToast />
		</>
	);
}
