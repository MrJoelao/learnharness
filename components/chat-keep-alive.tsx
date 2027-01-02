"use client";

import {
	createContext,
	memo,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type ComponentProps,
	type ReactNode,
} from "react";
import { ChatFromSeed } from "@/components/chat";
import { parseSessionSeed } from "@/components/session-seed";

export type ChatFromSeedProps = ComponentProps<typeof ChatFromSeed>;

const MAX_KEPT_CHATS = 4;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const subscribeToHydration = () => () => {};
const clientSnapshot = () => false;
const serverSnapshot = () => true;

export interface KeptChatEntry {
	chatId: string;
	props: ChatFromSeedProps;
}

interface ChatKeepAliveActions {
	register: (props: ChatFromSeedProps) => void;
	selectKeptChat: (chatId: string) => boolean;
	clearOptimistic: () => void;
	evictChat: (chatId: string) => void;
}

interface ChatKeepAliveState {
	entries: readonly KeptChatEntry[];
	activeChatId: string | null;
	showingKeptChat: boolean;
}

const ChatKeepAliveActionsContext = createContext<ChatKeepAliveActions | null>(null);
const ChatKeepAliveStateContext = createContext<ChatKeepAliveState | null>(null);

function chatIdFromPathname(pathname: string | null): string | null {
	if (!pathname || !pathname.startsWith("/chat/")) return null;
	const raw = pathname.slice("/chat/".length).split("/")[0] ?? "";
	if (!raw || raw === "new") return null;
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

/** Stable actions reference — never causes consumers (Chat, Sidebar) to re-render on route switches. */
export function useChatKeepAliveActions(): ChatKeepAliveActions | null {
	return useContext(ChatKeepAliveActionsContext);
}

export function mergeKeptChatProps(
	existing: ChatFromSeedProps,
	incoming: ChatFromSeedProps,
): { props: ChatFromSeedProps; changed: boolean } {
	if (existing.initialPrompt !== incoming.initialPrompt) {
		return { props: incoming, changed: true };
	}
	if (
		existing.courseHref !== incoming.courseHref ||
		existing.isArchived !== incoming.isArchived ||
		existing.kind !== incoming.kind
	) {
		return {
			props: {
				...existing,
				courseHref: incoming.courseHref,
				isArchived: incoming.isArchived,
				kind: incoming.kind,
			},
			changed: true,
		};
	}
	return { props: existing, changed: false };
}

/** Reactive state — only for ChatKeepAliveHost, AppShellContent, and active-row highlighting. */
export function useChatKeepAliveState(): ChatKeepAliveState | null {
	return useContext(ChatKeepAliveStateContext);
}

/**
 * Keeps up to MAX_KEPT_CHATS visited chat sessions warm in memory as stacked
 * CSS layers (`visibility: hidden` + `inert`) so switching between recent chats
 * is a single-frame compositor flip with zero DOM/layout teardown and zero
 * re-renders of inactive chats.
 */
export function ChatKeepAliveProvider({ pathname, children }: { pathname: string | null; children: ReactNode }) {
	const [entries, setEntries] = useState<KeptChatEntry[]>([]);
	const entriesRef = useRef(entries);
	entriesRef.current = entries;

	// Track which pathname the optimistic click originated from so it expires
	// automatically the instant Next.js commits the new pathname — no effect needed.
	const [optimistic, setOptimistic] = useState<{ chatId: string; fromPathname: string | null } | null>(null);
	const pathnameRef = useRef(pathname);
	pathnameRef.current = pathname;

	const routeChatId = chatIdFromPathname(pathname);
	const optimisticChatId = optimistic && optimistic.fromPathname === pathname ? optimistic.chatId : null;
	const activeChatId = optimisticChatId ?? routeChatId;
	const showingKeptChat = activeChatId !== null && entries.some((entry) => entry.chatId === activeChatId);

	const register = useCallback((props: ChatFromSeedProps) => {
		setEntries((prev) => {
			const idx = prev.findIndex((entry) => entry.chatId === props.chatId);
			if (idx !== -1) {
				const existing = prev[idx]!;
				const compactProps: ChatFromSeedProps = props.seedJson
					? { ...props, seedJson: undefined, parsedSeed: props.parsedSeed ?? existing.props.parsedSeed }
					: props;
				const merged = mergeKeptChatProps(existing.props, compactProps);
				if (idx === prev.length - 1 && !merged.changed) return prev;
				const updated: KeptChatEntry = merged.changed ? { chatId: props.chatId, props: merged.props } : existing;
				const next = prev.slice();
				next.splice(idx, 1);
				next.push(updated);
				return next;
			}
			// Decode once on first registration and drop the raw seedJson string so kept
			// chat layers do not pin megabytes of duplicate serialized JSON in RAM.
			const compactProps: ChatFromSeedProps = props.seedJson
				? { ...props, seedJson: undefined, parsedSeed: props.parsedSeed ?? parseSessionSeed(props.seedJson) }
				: props;
			const next = [...prev, { chatId: props.chatId, props: compactProps }];
			if (next.length <= MAX_KEPT_CHATS) return next;
			return next.slice(next.length - MAX_KEPT_CHATS);
		});
	}, []);

	const selectKeptChat = useCallback((chatId: string): boolean => {
		if (!entriesRef.current.some((entry) => entry.chatId === chatId)) {
			setOptimistic(null);
			return false;
		}
		setOptimistic({ chatId, fromPathname: pathnameRef.current });
		return true;
	}, []);

	const clearOptimistic = useCallback(() => {
		setOptimistic(null);
	}, []);

	const evictChat = useCallback((chatId: string) => {
		setEntries((prev) => {
			const next = prev.filter((entry) => entry.chatId !== chatId);
			return next.length === prev.length ? prev : next;
		});
		setOptimistic((prev) => (prev?.chatId === chatId ? null : prev));
	}, []);

	const actions = useMemo<ChatKeepAliveActions>(() => ({
		register,
		selectKeptChat,
		clearOptimistic,
		evictChat,
	}), [register, selectKeptChat, clearOptimistic, evictChat]);

	const state = useMemo<ChatKeepAliveState>(() => ({
		entries,
		activeChatId,
		showingKeptChat,
	}), [entries, activeChatId, showingKeptChat]);

	return (
		<ChatKeepAliveActionsContext.Provider value={actions}>
			<ChatKeepAliveStateContext.Provider value={state}>
				{children}
			</ChatKeepAliveStateContext.Provider>
		</ChatKeepAliveActionsContext.Provider>
	);
}

/** Memoized chat slot so flipping visibility on the wrapper never re-renders the chat subtree. */
const KeptChatBody = memo(function KeptChatBody({ props }: { props: ChatFromSeedProps }) {
	return <ChatFromSeed {...props} />;
});

/**
 * Renders all kept chats inside AppShell's content region as identically sized
 * `absolute inset-0` layers so switching between kept chats never changes layout
 * geometry (`position`/`width`/`height`) and only toggles visibility/opacity/z-index.
 */
export function ChatKeepAliveHost() {
	const state = useChatKeepAliveState();
	if (!state || state.entries.length === 0) return null;
	// The LRU order changes on navigation. Moving a mounted layer can reset
	// its transcript scroll, so keep the DOM order independent of recency.
	const layers = [...state.entries].sort((a, b) => a.chatId.localeCompare(b.chatId));
	return (
		<>
			{layers.map((entry) => {
				const isActive = state.activeChatId === entry.chatId;
				return (
					<div
						key={entry.chatId}
						data-chat-keep-alive={entry.chatId}
						data-active={isActive ? "true" : "false"}
						aria-hidden={!isActive || undefined}
						inert={!isActive || undefined}
						className={
							isActive
								? "absolute inset-0 z-0 h-dvh w-full"
								: "pointer-events-none invisible absolute inset-0 -z-10 h-dvh w-full overflow-hidden opacity-0"
						}
					>
						<KeptChatBody props={entry.props} />
					</div>
				);
			})}
		</>
	);
}

/**
 * Route entry rendered by app/chat/[id]/page.tsx.
 * On initial SSR/hydration, renders ChatFromSeed inline for zero hydration
 * mismatch and full SSR HTML. On client-side navigations, hands off to
 * ChatKeepAliveHost so the chat stays mounted across route switches.
 */
export function ChatRouteBridge(props: ChatFromSeedProps) {
	const actions = useChatKeepAliveActions();
	// A streamed route can hydrate after its provider has already mounted.
	const hydrating = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
	const [inline] = useState(!actions || hydrating);
	const propsRef = useRef(props);
	propsRef.current = props;

	useIsoLayoutEffect(() => {
		if (inline || !actions) return;
		actions.register(propsRef.current);
	}, [inline, actions, props.chatId, props.initialPrompt, props.courseHref, props.isArchived, props.kind]);

	if (inline) return <ChatFromSeed {...props} />;
	return null;
}

/**
 * Lesson view inside `/courses/[id]?lesson=X`. Evicts any kept `/chat/X` layer
 * on mount and unmount so returning to `/chat/X` always reflects messages sent
 * from the course workspace.
 */
export function ChatLessonSurface(props: ChatFromSeedProps) {
	const actions = useChatKeepAliveActions();

	useIsoLayoutEffect(() => {
		if (!actions) return;
		actions.evictChat(props.chatId);
		return () => {
			actions.evictChat(props.chatId);
		};
	}, [actions, props.chatId]);

	return <ChatFromSeed {...props} />;
}
