import { useEffect, useRef, useState } from "react";
import { Hint } from "@/components/ui/hint";
import { useSafeRouter } from "@/components/use-safe-router";
import { DumbbellIcon, MessageSquareDotIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { cn } from "@/lib/utils";
import type { ChatDirectoryItem, ChatListItem } from "@/src/core";

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
export type SessionRowItem = ChatListItem | ChatDirectoryItem;

function sessionStatusText(chat: SessionRowItem): string | null {
	if (chat.compacting) return "Compacting context";
	if (chat.pendingQuestion) return "Waiting for input";
	if ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) {
		return "Problem waiting";
	}
	if (chat.busy) return "Working…";
	return null;
}

/**
 * Renders the session status indicator in the right metadata cluster.
 * Keeps rows strictly single-line (never expands row height).
 * Uses subtle monochromatic icons / spinners with tooltips and accessible screen-reader labels.
 */
export function SessionStatusMeta({
	status,
	isBusy,
}: {
	status: string | null;
	isBusy?: boolean;
}) {
	if (isBusy || status === "Working…" || status === "Compacting context") {
		const label = status === "Compacting context" ? "Compacting context" : "Working";
		const tooltip = status === "Compacting context" ? "Compacting context" : "Working…";
		return (
			<Hint label={tooltip} side="left">
				<span
					className="inline-flex size-3 shrink-0 items-center justify-center text-muted-foreground/70 transition-colors hover:text-muted-foreground/90 cursor-default"
					title={tooltip}
				>
					<BrailleSpinner label={label} />
					<span className="sr-only">{tooltip}</span>
				</span>
			</Hint>
		);
	}

	if (!status) return null;

	if (status === "Waiting for input" || status === "Problem waiting") {
		return (
			<Hint label={status} side="left">
				<span
					className="inline-flex size-3 shrink-0 items-center justify-center text-muted-foreground/60 transition-colors hover:text-muted-foreground/90 cursor-default"
					title={status}
				>
					<MessageSquareDotIcon className="size-3 shrink-0" aria-hidden="true" />
					<span className="sr-only">{status}</span>
				</span>
			</Hint>
		);
	}

	return (
		<Hint label={status} side="left">
			<span
				className="inline-flex size-3 shrink-0 items-center justify-center text-muted-foreground/60 transition-colors hover:text-muted-foreground/90 cursor-default"
				title={status}
			>
				<span className="sr-only">{status}</span>
			</span>
		</Hint>
	);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	onRename,
	kbdSelected = false,
	onContextMenu,
	folderPath,
	compact = false,
	style,
}: {
	chat: SessionRowItem;
	active: boolean;
	onOpen: () => void;
	/** Double-click starts the inline rename. */
	onRename?: () => void;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	/** Optional folder path displayed during search (e.g. "SO Lab / Assembly") */
	folderPath?: string | null;
	compact?: boolean;
	style?: React.CSSProperties;
}) {
	const status = sessionStatusText(chat);
	const isBusy = Boolean(chat.busy || chat.compacting);
	const router = useSafeRouter();
	const prefetchChat = () => router.prefetch(`/chat/${chat.id}`);

	return (
		<button
			type="button"
			aria-current={active ? "page" : undefined}
			onClick={(e) => {
				if (e.detail > 1) return;
				onOpen();
			}}
			onDoubleClick={onRename}
			onContextMenu={onContextMenu}
			onPointerEnter={prefetchChat}
			onFocus={prefetchChat}
			data-session-id={chat.id}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			className={cn(
				"group relative mb-0.5 flex w-full items-center gap-1.5 rounded-lg py-1.5 pl-2.5 pr-2 text-left transition-colors hover:bg-muted/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
				active && "bg-accent text-foreground",
				kbdSelected && !active && "bg-accent/40 ring-1 ring-border",
			)}
			style={style}
		>
			<span className="min-w-0 flex-1">
				{folderPath && (
					<span
						data-testid="session-folder-path"
						className="block truncate text-[10px] text-muted-foreground/75 font-mono leading-none mb-0.5"
					>
						{folderPath}
					</span>
				)}
				{/* Title and date row with dedicated icon slot and fixed-position date */}
				<div className="flex h-5 items-center justify-between gap-1.5 min-w-0">
					<span className={cn("truncate text-sm leading-snug min-w-0", chat.dormant ? "text-muted-foreground" : "text-foreground", compact ? "font-ui" : "font-prose")}>
						{chat.title}
					</span>
					<div className="flex items-center gap-1.5 shrink-0 ml-auto pl-1.5">
						{(!compact || isBusy) && <SessionStatusMeta status={status} isBusy={isBusy} />}
						{(chat.kind ?? "teach") === "practice" && (
							<DumbbellIcon className="size-3 shrink-0 text-muted-foreground/60" aria-label="Practice session" />
						)}
						{chat.dormant ? (
							<span data-testid="session-dormant" className="shrink-0 text-[10px] text-foreground/80">Not started</span>
						) : !compact && (
							<span className={cn(
								"min-w-[44px] text-right text-[10px] tabular-nums shrink-0",
								active ? "text-foreground/80" : "text-muted-foreground/60",
							)}>
								{timeAgo(chat.updatedAt)}
							</span>
						)}
					</div>
				</div>
			</span>
		</button>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The meta line stays so the row never changes height mid-edit. */
export function RenameRow({
	chat,
	onCommit,
	onCancel,
	compact = false,
	style,
}: {
	chat: SessionRowItem;
	onCommit: (next: string) => void;
	onCancel: () => void;
	compact?: boolean;
	style?: React.CSSProperties;
}) {
	const [draft, setDraft] = useState(chat.title);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const committedRef = useRef(false);
	const cancelledRef = useRef(false);
	const status = sessionStatusText(chat);
	const isBusy = Boolean(chat.busy || chat.compacting);

	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);

	const handleCommit = (val: string) => {
		if (committedRef.current || cancelledRef.current) return;
		committedRef.current = true;
		const trimmed = val.trim();
		if (!trimmed) {
			onCancel();
		} else {
			onCommit(trimmed);
		}
	};

	const handleCancel = () => {
		if (committedRef.current || cancelledRef.current) return;
		cancelledRef.current = true;
		onCancel();
	};

	return (
		<div
			data-testid="session-rename-row"
			className="relative mb-0.5 flex w-full items-center gap-1.5 rounded-lg bg-accent py-1.5 pl-2.5 pr-2"
			style={style}
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-2.5. The input here is borderless
			    and padding-free at the exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<div className="flex h-5 items-center justify-between gap-1.5 min-w-0">
					<input
						ref={inputRef}
						value={draft}
						spellCheck={false}
						onChange={(e) => setDraft(e.target.value)}
						onBlur={() => handleCommit(draft)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								handleCommit(draft);
							}
							if (e.key === "Escape") {
								e.stopPropagation();
								handleCancel();
							}
						}}
						aria-label="Rename session"
						data-testid="session-rename-input"
						className={cn("w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-sm leading-snug text-foreground outline-none", compact ? "font-ui" : "font-prose")}
					/>
					<div className="flex items-center gap-1.5 shrink-0 ml-auto pl-1.5">
						{(!compact || isBusy) && <SessionStatusMeta status={status} isBusy={isBusy} />}
						{(chat.kind ?? "teach") === "practice" && (
							<DumbbellIcon className="size-3 shrink-0 text-muted-foreground/60" aria-label="Practice session" />
						)}
						{!compact && (
							<span className="min-w-[44px] text-right text-[10px] tabular-nums text-muted-foreground/60 shrink-0">
								{timeAgo(chat.updatedAt)}
							</span>
						)}
					</div>
				</div>
			</span>
		</div>
	);
}
